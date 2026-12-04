Film render-stall repro (S3). From the repo root:

    export TMPDIR=$PWD/.tmp PLAYWRIGHT_BROWSERS_PATH=$PWD/.playwright-browsers
    REPEATS=16 npx playwright test -c .crew/audit/s3-stall-repro/pw.config.ts

Starts its own dev server on port 4003 (--strictPort --bypass-lock), 3 workers. Each repeat opens Film, waits for the stage,
clicks a performer and checks that `data-selected-ids` in the DOM follows the probe. A stall prints `STALL n {...}` with the React
root lanes (pendingLanes == suspendedLanes, no callback = the DOM root is suspended).
