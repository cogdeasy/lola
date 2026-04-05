#!/usr/bin/env node
// Mock Devin CLI for E2E testing.
// Detects call type from args and returns realistic output with delays.

const fs = require('fs');
const path = require('path');

const FIXTURES = path.join(__dirname, 'fixtures');

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function streamFile(filepath, delayMs = 350) {
  const text = fs.readFileSync(filepath, 'utf-8');
  const lines = text.split('\n');
  for (const line of lines) {
    process.stdout.write(line + '\n');
    await sleep(delayMs + Math.random() * 150);
  }
}

async function main() {
  const args = process.argv.slice(2);

  // Handle `devin list --format json`
  if (args.includes('list')) {
    process.stdout.write('[]');
    process.exit(0);
  }

  // Handle `devin mcp list`
  if (args.includes('mcp')) {
    process.stdout.write('[]');
    process.exit(0);
  }

  // Extract prompt: support both '-p <prompt>' and legacy '-- <prompt>' formats
  let prompt = '';
  const pIdx = args.indexOf('-p');
  const dashIdx = args.indexOf('--');
  if (pIdx !== -1 && pIdx + 1 < args.length) {
    prompt = args[pIdx + 1];
  } else if (dashIdx !== -1) {
    prompt = args.slice(dashIdx + 1).join(' ');
  } else {
    prompt = args.join(' ');
  }

  // Decomposition call
  if (prompt.includes('Break the following goal into 2-5 subtasks')) {
    await sleep(2000); // Simulate LLM thinking time
    const json = fs.readFileSync(path.join(FIXTURES, 'decompose-tokyo.json'), 'utf-8');
    process.stdout.write(json);
    process.exit(0);
  }

  // Task execution calls — match by task title in the prompt
  const taskOutputMap = {
    'Research Tokyo flight routes': 'research-routes.txt',
    'Compare booking platforms': 'compare-platforms.txt',
    'Analyse price patterns': 'analyse-patterns.txt',
    'Compile final recommendations': 'compile-recommendations.txt',
  };

  for (const [title, file] of Object.entries(taskOutputMap)) {
    if (prompt.includes(title)) {
      await sleep(500); // Startup delay
      await streamFile(path.join(FIXTURES, 'task-outputs', file), 300);
      process.exit(0);
    }
  }

  // Fallback for any other prompt
  await sleep(1000);
  process.stdout.write('Task completed successfully.\n');
  process.exit(0);
}

main().catch(err => {
  process.stderr.write(err.message + '\n');
  process.exit(1);
});
