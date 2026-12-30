//! Cut the power at an exact moment and restart from what the disk confirmed.
//! A small layer under SQLite copies each file when SQLite asks the system to
//! sync it. Those copies are the worst case: no unconfirmed write survives.
use factory::{
    engine::Sessions,
    runtime::{Status, Task},
    service::Service,
};
use rusqlite::{Connection, ffi};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    ffi::{CStr, c_char, c_int},
    fs,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex, Once},
};

struct Open {
    path: PathBuf,
    methods: *const ffi::sqlite3_io_methods,
}
// SAFETY: SQLite's method tables are static. Only their address is shared.
unsafe impl Send for Open {}

static FILES: LazyLock<Mutex<HashMap<usize, Open>>> = LazyLock::new(Default::default);

fn image(path: &Path) -> PathBuf {
    let dir = path.parent().unwrap().join("confirmed");
    fs::create_dir_all(&dir).unwrap();
    dir.join(path.file_name().unwrap())
}

fn base() -> *mut ffi::sqlite3_vfs {
    static BASE: LazyLock<usize> = LazyLock::new(|| {
        // SAFETY: a null name returns the built-in default, which is static.
        unsafe { ffi::sqlite3_vfs_find(std::ptr::null()) as usize }
    });
    *BASE as *mut _
}

unsafe extern "C" fn sync(file: *mut ffi::sqlite3_file, flags: c_int) -> c_int {
    let files = FILES.lock().unwrap();
    let open = &files[&(file as usize)];
    // SAFETY: this is the original method for a file SQLite still has open.
    let code = unsafe { (*open.methods).xSync.unwrap()(file, flags) };
    fs::copy(&open.path, image(&open.path)).unwrap();
    code
}

unsafe extern "C" fn open(
    _: *mut ffi::sqlite3_vfs,
    name: *const c_char,
    file: *mut ffi::sqlite3_file,
    flags: c_int,
    out: *mut c_int,
) -> c_int {
    // SAFETY: forward SQLite's own arguments, then replace one method in a
    // private copy of the table. The file keeps the layout of the base layer.
    unsafe {
        let code = (*base()).xOpen.unwrap()(base(), name, file, flags, out);
        let methods = (*file).pMethods;
        if code == ffi::SQLITE_OK && !name.is_null() && !methods.is_null() {
            let path = PathBuf::from(CStr::from_ptr(name).to_str().unwrap());
            let mut patched = std::ptr::read(methods);
            patched.xSync = Some(sync);
            (*file).pMethods = Box::leak(Box::new(patched));
            FILES
                .lock()
                .unwrap()
                .insert(file as usize, Open { path, methods });
        }
        code
    }
}

unsafe extern "C" fn delete(
    _: *mut ffi::sqlite3_vfs,
    name: *const c_char,
    directory: c_int,
) -> c_int {
    // SAFETY: forward SQLite's own arguments.
    unsafe {
        let _ = fs::remove_file(image(Path::new(CStr::from_ptr(name).to_str().unwrap())));
        (*base()).xDelete.unwrap()(base(), name, directory)
    }
}

fn watch_disk() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        // SAFETY: the copy lives for the whole process and overrides only
        // these calls. This test binary opens no database before it.
        unsafe {
            let mut vfs = std::ptr::read(base());
            vfs.pNext = std::ptr::null_mut();
            vfs.zName = c"power-cut".as_ptr();
            vfs.xOpen = Some(open);
            vfs.xDelete = Some(delete);
            let vfs = Box::leak(Box::new(vfs));
            assert_eq!(ffi::sqlite3_vfs_register(vfs, 1), ffi::SQLITE_OK);
        }
    });
}

const DEFINITION: &str = "version: 1
workspaces:
  - id: one
    name: One
    boards: [{id: inbox, name: Inbox}, {id: done, name: Done}]
    factories:
      - id: main
        name: Main
        agents:
          - {id: writer, name: Writer, provider: counted, watches: [inbox], outputs: [done]}
";

struct Project {
    root: tempfile::TempDir,
    app: Service,
}

impl Project {
    fn at(root: tempfile::TempDir) -> Self {
        watch_disk();
        fs::write(root.path().join("factory.yaml"), DEFINITION).unwrap();
        let app = Service::open(&root.path().join("factory.yaml")).unwrap();
        Self { root, app }
    }

    fn new(mode: &str) -> Self {
        let project = Self::at(tempfile::tempdir().unwrap());
        assert_eq!(project.storage(mode)["mode"], mode);
        project
    }

    fn data(&self) -> PathBuf {
        self.root.path().join(".factory")
    }

    fn storage(&self, mode: &str) -> Value {
        let request = json!({"action":"storage","request":{"operation":"mode","mode":mode}});
        self.app
            .execute(serde_json::from_value(request).unwrap())
            .unwrap()
    }

    fn enqueue(&self) {
        let config = self.app.config().unwrap();
        self.app
            .runtime
            .enqueue(&config.workspaces[0], "inbox", "Do this once", None)
            .unwrap();
    }

    /// The agent notes every start and keeps the disk as it was at that moment.
    async fn work(&self) -> bool {
        let script = format!(
            "cd '{}' && echo started >> starts && rm -rf cut && cp -R .factory/confirmed cut && cat > /dev/null && echo Finished",
            self.root.path().display()
        );
        let sessions =
            Sessions::from([("counted".to_owned(), vec!["sh".into(), "-c".into(), script])]);
        let config = self.app.config().unwrap();
        self.app.runtime.tick(&config, &sessions).await.unwrap()
    }

    fn starts(&self) -> usize {
        fs::read_to_string(self.root.path().join("starts")).map_or(0, |log| log.lines().count())
    }

    /// Start again on another machine that has only these files.
    fn restart(disk: &Path) -> Self {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join(".factory");
        fs::create_dir(&data).unwrap();
        for file in fs::read_dir(disk).unwrap() {
            let file = file.unwrap();
            fs::copy(file.path(), data.join(file.file_name())).unwrap();
        }
        Self::at(root)
    }

    fn cut(&self) -> Self {
        Self::restart(&self.data().join("confirmed"))
    }

    fn tasks(&self) -> Vec<Task> {
        self.app.runtime.tasks().unwrap()
    }

    fn expire(&self) {
        Connection::open(self.data().join("tasks.sqlite3"))
            .unwrap()
            .execute(
                "UPDATE factory_tasks SET lease_until=1 WHERE status='running'",
                [],
            )
            .unwrap();
    }
}

#[tokio::test]
async fn a_power_cut_never_starts_the_same_task_twice() {
    for mode in ["standard", "raspberry"] {
        let project = Project::new(mode);
        project.enqueue();
        // Prove that the model really loses what the disk did not confirm.
        let waiting = usize::from(mode == "standard");
        assert_eq!(project.cut().tasks().len(), waiting, "{mode}");

        assert!(project.work().await);
        assert_eq!(project.starts(), 1);

        // The power fails right as the agent starts.
        let restarted = Project::restart(&project.root.path().join("cut"));
        assert_eq!(restarted.tasks()[0].status, Status::Running, "{mode}");
        assert!(!restarted.work().await);
        // Once the lost worker's claim expires, a person decides about it.
        restarted.expire();
        assert!(!restarted.work().await);
        let task = &restarted.tasks()[0];
        assert_eq!(task.status, Status::Failed, "{mode}");
        assert!(task.error.contains("Check for external side effects"));
        assert_eq!(restarted.starts(), 0, "{mode}");
    }
}

#[tokio::test]
async fn an_unconfirmed_result_is_not_repeated_and_the_minute_flush_keeps_it() {
    let project = Project::new("raspberry");
    project.enqueue();
    assert!(project.work().await);
    let done = |project: &Project| {
        let tasks = project.tasks();
        let origin = tasks.iter().find(|task| task.parent.is_empty()).unwrap();
        (origin.status, tasks.len())
    };
    assert_eq!(done(&project), (Status::Completed, 2));

    let early = project.cut();
    assert_eq!(done(&early), (Status::Running, 1));
    early.expire();
    assert!(!early.work().await);
    assert_eq!(early.starts(), 0);

    project.app.flush_storage().unwrap();
    assert_eq!(done(&project.cut()), (Status::Completed, 2));

    // Returning to the standard mode also confirms everything before it.
    project.enqueue();
    assert_eq!(project.cut().tasks().len(), 2);
    project.storage("standard");
    assert_eq!(project.cut().tasks().len(), 3);
    project.enqueue();
    assert_eq!(project.cut().tasks().len(), 4);
}

#[test]
fn a_command_without_a_server_confirms_its_changes_when_it_ends() {
    let Project { root, app } = Project::new("raspberry");
    let ws = &app.config().unwrap().workspaces[0];
    app.runtime
        .enqueue(ws, "inbox", "From a script", None)
        .unwrap();
    let disk = root.path().join(".factory/confirmed");
    assert!(Project::restart(&disk).tasks().is_empty());
    drop(app);
    assert_eq!(Project::restart(&disk).tasks().len(), 1);
}

#[test]
fn a_running_service_follows_a_mode_another_process_chose() {
    let project = Project::new("standard");
    let other = Service::open(project.app.config_path()).unwrap();
    project.storage("raspberry");
    let config = other.config().unwrap();
    let ws = &config.workspaces[0];
    other.runtime.enqueue(ws, "inbox", "Later", None).unwrap();
    assert!(project.cut().tasks().is_empty());
    let metric = json!({"action":"metrics","workspace":"one",
        "request":{"operation":"record","id":"leads","value":1,"key":"a"}});
    other
        .execute(serde_json::from_value(metric).unwrap())
        .unwrap();
    assert!(project.cut().tasks().is_empty());
    // Stopping work is a safety control, so it never waits for the next round.
    other.runtime.set_paused("one", true).unwrap();
    let restarted = project.cut();
    assert_eq!(restarted.app.runtime.paused().unwrap(), ["one"]);
    assert_eq!(restarted.tasks().len(), 1);
}

#[tokio::test]
async fn a_finished_result_waits_for_a_busy_database() {
    let project = Project::new("standard");
    project.enqueue();
    let path = project.data().join("tasks.sqlite3");
    let root = project.root.path().to_owned();
    let blocker = std::thread::spawn(move || {
        while !root.join("cut").exists() {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        let db = Connection::open(path).unwrap();
        db.execute_batch("BEGIN IMMEDIATE").unwrap();
        // Longer than SQLite itself waits for another writer.
        std::thread::sleep(std::time::Duration::from_secs(7));
    });
    assert!(project.work().await);
    blocker.join().unwrap();
    assert_eq!(project.starts(), 1);
    assert!(
        project
            .tasks()
            .iter()
            .any(|task| task.status == Status::Completed && task.output.contains("Finished"))
    );
}
