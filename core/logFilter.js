// ============================================
// STORM CYBER MD - LOG FILTER
// DEVELOPED BY STORM X
// ============================================

// Keep repeated Baileys decryption messages quiet.
// Real errors must still be displayed.

const originalError = console.error;
const originalLog = console.log;
const originalWarn = console.warn;

const isNoise = (args) => {
  const message = String(args.join(' '));

  return (
    message.includes('Bad MAC') ||
    message.includes('Session error') ||
    message.includes('MessageCounterError') ||
    message.includes('Failed to decrypt') ||
    message.includes('[PAIR DEBUG]') ||
    message.includes('[PAIR SOCKET CHECK]') ||
    message.includes('[MAIN PAIR CLOSE DIAGNOSTIC]')
  );
};

console.error = (...args) => {
  if (isNoise(args)) return;
  originalError(...args);
};

console.log = (...args) => {
  if (isNoise(args)) return;
  originalLog(...args);
};

console.warn = (...args) => {
  if (isNoise(args)) return;
  originalWarn(...args);
};
