#!/usr/bin/env node

import { main } from "../lib/cli.mjs";

main(process.argv.slice(2)).catch((error) => {
  console.error(`local-highlight: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
