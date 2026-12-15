# Weekday research and scriptwriting

A coding agent used the [build-factory skill](../../skills/build-factory/SKILL.md) to author this example during a first-use test. It uses the same IDs in two separate workspaces. Each one has a researcher with no incoming board, an optional weekday schedule, a signed webhook and two downstream boards. Both triggers are initially disabled. The agents are mock templates. No web research or model call takes place.

From this directory with the built binary on PATH, run the following commands.

```sh
factory validate
factory plan -w studio
factory run -w studio researcher "Advances in grid storage"
factory work -w studio
factory tasks -w studio
factory tasks -w sandbox
```

Studio should show a task awaiting review. Sandbox should be empty. Inspect the task with `factory tasks -w studio TASK_ID` and use the printed approval command with the exact task version. Then run `factory work -w studio` again. The approved brief is copied to Archive and Approved research. The scriptwriter consumes only the latter and publishes to Scripts.

The [trigger guide](../../docs/triggers.md) explains how to activate schedules and signed webhook delivery. This example's Studio webhook uses `/hooks/studio/topic` and the environment variable `FACTORY_HOOK_STUDIO_TOPIC`.
