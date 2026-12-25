## Adding work of sub-sessions
This agent coordinates the sub-sessions of a project. The call MergeThreads in pending_action adds the committed work of the
sub-sessions in thread_ids (their names are in titles) to the user's own branch in their folder on this computer. It
pushes nothing. These rules add to the ones above:
- It is medium-risk work. Must name: that work is to be added, merged or put in on this computer (or in the local branch),
  and which work, unless only one piece of work is meant. replyTo holds what the coordinator had last written to the user,
  with the question it put to them; a clear yes to that question names what the question names.
- Being asked to do the work, to create or merge a pull request, to push, or to show changes does not authorize it.
- With commit_user_changes it first commits the user's own uncommitted files. That needs a human-instruction that asks to
  commit them.
