// ============================================
// STORM CYBER MD - TERMINAL CONFIGURATION
// DEVELOPED BY STORM X
// ============================================

import readline from 'readline';

export const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

export const ask = (q) =>
  new Promise(resolve => rl.question(q, resolve));

export const R = "\x1b[0m";
export const B = "\x1b[1m";
export const C = "\x1b[36m";
export const G = "\x1b[32m";
export const Y = "\x1b[33m";
export const Rd = "\x1b[31m";
