//! Health-gated systemd watchdog. Runs on the existing server runtime.
use std::{
    env, fs, io,
    net::Ipv4Addr,
    os::{
        linux::net::SocketAddrExt,
        unix::{
            ffi::OsStrExt,
            net::{SocketAddr, UnixDatagram},
        },
    },
    process::Command,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time,
};

const INTERVAL: Duration = Duration::from_secs(20);
const TIMEOUT: Duration = Duration::from_secs(5);

async fn probe(port: u16, timeout: Duration) -> io::Result<bool> {
    time::timeout(timeout, async {
        let mut socket = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await?;
        // A numeric loopback address bypasses DNS, the public proxy and credentials.
        let request = format!(
            "GET /api/v1/session HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\n\
             User-Agent: Factory-HealthCheck/1.0\r\nConnection: close\r\n\r\n"
        );
        socket.write_all(request.as_bytes()).await?;
        let mut buf = [0; 4096];
        let mut used = 0;
        while used < buf.len() {
            let count = socket.read(&mut buf[used..]).await?;
            if count == 0 {
                return Ok(complete_response(&buf[..used]));
            }
            used += count;
        }
        Ok(false)
    })
    .await?
}

fn complete_response(bytes: &[u8]) -> bool {
    let Some((headers, body)) = std::str::from_utf8(bytes)
        .ok()
        .and_then(|s| s.split_once("\r\n\r\n"))
    else {
        return false;
    };
    let mut lines = headers.lines();
    let mut status = lines.next().unwrap_or_default().split_ascii_whitespace();
    if !matches!(status.next(), Some("HTTP/1.0" | "HTTP/1.1"))
        || !matches!(status.next().and_then(|s| s.parse::<u16>().ok()), Some(200))
    {
        return false;
    }
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            return false;
        };
        if name.eq_ignore_ascii_case("transfer-encoding")
            || (name.eq_ignore_ascii_case("content-length")
                && value.trim().parse() != Ok(body.len()))
        {
            return false;
        }
    }
    !body.is_empty()
}

pub async fn check() -> bool {
    probe(4141, TIMEOUT).await.unwrap_or(false)
}

fn period(usec: Option<&str>, pid: Option<&str>) -> Option<Duration> {
    if let Some(pid) = pid
        && pid.parse::<u32>().ok() != Some(std::process::id())
    {
        return None;
    }
    let deadline = Duration::from_micros(usec?.parse().ok()?);
    (!deadline.is_zero()).then(|| INTERVAL.min(deadline / 3))
}

fn address(name: &std::ffi::OsStr) -> io::Result<SocketAddr> {
    if let Some(bytes) = name.as_bytes().strip_prefix(b"@") {
        SocketAddr::from_abstract_name(bytes)
    } else if name.as_bytes().starts_with(b"/") {
        SocketAddr::from_pathname(name)
    } else {
        Err(io::Error::other("Invalid systemd notification socket"))
    }
}

async fn supervise(port: u16, interval: Duration, socket: UnixDatagram, dest: SocketAddr) {
    let mut ticks = time::interval(interval);
    ticks.set_missed_tick_behavior(time::MissedTickBehavior::Skip);
    loop {
        // The first tick is immediate, also after a signed update re-execs us.
        ticks.tick().await;
        if probe(port, TIMEOUT.min(interval / 2))
            .await
            .unwrap_or(false)
        {
            // systemd owns the timeout. A failed send is another missed heartbeat.
            let _ = socket.send_to_addr(b"WATCHDOG=1", &dest);
        }
    }
}

pub fn start(port: u16) -> Result<Option<tokio::task::JoinHandle<()>>, String> {
    let Some(interval) = period(
        env::var("WATCHDOG_USEC").ok().as_deref(),
        env::var("WATCHDOG_PID").ok().as_deref(),
    ) else {
        return Ok(None);
    };
    let Some(name) = env::var_os("NOTIFY_SOCKET") else {
        return Ok(None);
    };
    let dest = address(&name).map_err(|e| e.to_string())?;
    let socket = UnixDatagram::unbound().map_err(|e| e.to_string())?;
    socket.set_nonblocking(true).map_err(|e| e.to_string())?;
    Ok(Some(tokio::spawn(supervise(port, interval, socket, dest))))
}

pub fn install(watchdog: bool, dry_run: bool) -> Result<(serde_json::Value, String), String> {
    const SERVER: &str = include_str!("../scripts/systemd/zelto-factory.service");
    const MONITOR: &str = include_str!("../scripts/systemd/watchdog.conf");
    if dry_run {
        let monitor = if watchdog { MONITOR } else { "" };
        return Ok((
            serde_json::json!({"server":SERVER,"watchdog":monitor}),
            format!("{SERVER}\n{monitor}"),
        ));
    }
    let result = Command::new("/bin/sh")
        .env_clear()
        .env("PATH", "/usr/sbin:/usr/bin:/sbin:/bin")
        .args([
            "-c",
            include_str!("../scripts/systemd/install.sh"),
            "install-service",
            if watchdog { "yes" } else { "no" },
            SERVER,
            MONITOR,
        ])
        .stdin(fs::File::open("/proc/self/exe").map_err(|e| e.to_string())?)
        .output()
        .map_err(|e| e.to_string())?;
    if !result.status.success() {
        return Err(format!(
            "Service installation failed. {}",
            String::from_utf8_lossy(&result.stderr).trim()
        ));
    }
    let message = if watchdog {
        "Factory enabled with the systemd HTTP watchdog."
    } else {
        "Factory enabled."
    };
    Ok((
        serde_json::json!({"enabled":true,"watchdog":watchdog}),
        message.into(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    #[test]
    fn checks_are_opt_in_and_only_for_the_main_pid() {
        assert_eq!(period(None, None), None);
        assert_eq!(period(Some("0"), None), None);
        assert_eq!(period(Some("75000000"), Some("0")), None);
        let pid = std::process::id().to_string();
        assert_eq!(period(Some("75000000"), Some(&pid)), Some(INTERVAL));
        assert_eq!(period(Some("9000000"), None), Some(Duration::from_secs(3)));
        let (plan, _) = install(true, true).unwrap();
        let settings = plan["watchdog"].as_str().unwrap();
        assert!(settings.contains("NotifyAccess=main\n"));
        assert!(settings.contains("WatchdogSec=75s\n"));
        assert!(!settings.contains("ExecStart"));
        assert_eq!(install(false, true).unwrap().0["watchdog"], "");
    }

    #[tokio::test]
    async fn only_a_complete_successful_probe_sends_a_heartbeat() {
        let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notify");
        let receiver = tokio::net::UnixDatagram::bind(&path).unwrap();
        assert_eq!(
            address("@factory-test".as_ref())
                .unwrap()
                .as_abstract_name(),
            Some(b"factory-test".as_slice())
        );
        let task = tokio::spawn(supervise(
            port,
            Duration::from_millis(300),
            UnixDatagram::unbound().unwrap(),
            address(path.as_os_str()).unwrap(),
        ));
        let mut buf = [0; 256];
        for status in [503, 200] {
            let (mut client, _) = time::timeout(Duration::from_secs(2), listener.accept())
                .await
                .unwrap()
                .unwrap();
            client.read_exact(&mut buf[..4]).await.unwrap();
            assert_eq!(&buf[..4], b"GET ");
            let mut request = Vec::new();
            client.read_buf(&mut request).await.unwrap();
            assert!(receiver.try_recv(&mut buf).is_err());
            let reply = format!("HTTP/1.0 {status} Test\r\nContent-Length: 2\r\n\r\n{{}}");
            client.write_all(reply.as_bytes()).await.unwrap();
            client.shutdown().await.unwrap();
        }
        let count = time::timeout(Duration::from_secs(2), receiver.recv(&mut buf))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(&buf[..count], b"WATCHDOG=1");
        task.abort();
    }

    #[test]
    fn checks_only_the_local_session_response() {
        for (status, expected) in [(200, true), (302, false), (403, false), (503, false)] {
            let response = format!(
                "HTTP/1.0 {status} Test\r\nLocation: /other\r\nContent-Length: 2\r\n\r\n{{}}"
            );
            assert_eq!(complete_response(response.as_bytes()), expected);
        }
        for bad in [
            "HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nshort",
            "HTTP/1.1 200 OK\r\nContent-Length: bad\r\n\r\n",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n",
            "HTTP/1.1 200 OK\r\n",
            "",
        ] {
            assert!(!complete_response(bad.as_bytes()));
        }
    }

    #[tokio::test]
    async fn deadline_includes_body_and_the_request_is_anonymous() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            for stall in [false, true] {
                let (mut socket, _) = listener.accept().unwrap();
                let mut lines = BufReader::new(&socket).lines().map(Result::unwrap);
                assert_eq!(lines.next().unwrap(), "GET /api/v1/session HTTP/1.0");
                assert_eq!(lines.next().unwrap(), format!("Host: 127.0.0.1:{port}"));
                assert_eq!(lines.next().unwrap(), "User-Agent: Factory-HealthCheck/1.0");
                assert_eq!(lines.next().unwrap(), "Connection: close");
                assert_eq!(lines.next().unwrap(), "");
                socket
                    .write_all(b"HTTP/1.0 200 OK\r\nContent-Length: 2\r\n\r\n")
                    .unwrap();
                if stall {
                    std::thread::sleep(Duration::from_millis(500));
                } else {
                    socket.write_all(b"{}").unwrap();
                }
            }
        });
        assert!(probe(port, TIMEOUT).await.unwrap());
        assert!(probe(port, Duration::from_millis(150)).await.is_err());
        server.join().unwrap();
    }
}
