# From notes to a recording queue

Start with a topic and your own source notes. The Research factory hands an approved brief to the Script factory. Approving the script puts it on **Ready to record**. Nothing records or publishes a video.

Both agents start with the mock provider. It renders their instructions with your input so you can test the workflow offline. Replace that text during review, choose a manual worker, or connect a trusted provider to generate original drafts.

## In the editor

1. If you ran `factory init --template content`, open **Factories → Research**. From another starter, choose **New workspace**, name it Video and choose **Content**.
2. In Research, add a task to **Topics**. Try “Three identical webhook deliveries arrived while the team was away. Only one ticket appeared.”
3. In **Channels → Available**, pick up the **Approved briefs** task. Open it under **Assigned to me**. Replace the mock brief with “Show how one support ticket survives repeated deliveries.” Choose **Approve and release**.
4. In **Available**, pick up the **Ready to record** task. Open it under **Assigned to me**, replace the template with your script and choose **Approve and release**.
5. Open **Factories → Script** and select the queued item on **Ready to record**. The task stays queued until someone adds a worker. Its parent links back to the script and original notes.

## In an empty directory

With the Factory binary on your PATH, run these commands.

```sh
factory init --template content
factory doctor -w content
factory enqueue -w content topics "What happens when the same webhook arrives three times?"
factory work -w content
factory tasks -w content
```

Inspect the task awaiting review on **Approved briefs** with `factory tasks -w content TASK_ID`. Use its printed review command and append the edited brief in quotes. Run `factory work -w content` again and inspect the script before approving it. You can also use `factory serve` to keep workers running between reviews.

## Generate real drafts

Configure an operator-approved provider such as [T3](../../integrations/t3/README.md). With T3, bind both `researcher` and `writer` to your actual workspace ID, repository, environment and model. Change both agents to the matching settings. Open **Doctor** before testing. Keep review enabled on **Approved briefs** and **Ready to record**. A review gates the handoff and cannot undo a provider's tool calls.

The weekday schedule and signed topic webhook start disabled. The schedule runs the researcher directly, independently of the Topics queue. Replace its example prompt with concrete source material before enabling it. Configure a separate signing key for each workspace before [connecting a webhook](../../docs/triggers.md). Treat incoming text as untrusted and restrict provider permissions accordingly.
