# Java Sample for Debugging with reAlize

This directory contains a small Java project designed to be interesting to debug:

- Concurrency race: `ConcurrentCounter` without synchronization
- Heavy recursion: `Fibonacci#fibRecursive`
- Lock ordering pitfall with timeouts: `DeadlockProne`

Run or debug the `Main` class. VS Code launch config is provided under `.vscode/launch.json` at the repository root.

Build and run manually:

```bash
# compile
npm run java:compile

# run
npm run java:run
```

Requirements: JDK 11+ and the VS Code Java extension pack if you want to use the debugger.
