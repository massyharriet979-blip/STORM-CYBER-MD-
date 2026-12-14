import { recoverPermanentDisconnects } from './permanentDisconnectRecovery.js'
export function createStartup({
  loadCommands,
  
  startWhatsApp,
  startServerAPI,
  startServerLifecycle,
  R,
  Rd
}) {
  let serverReady = false;

  async function safeStart() {
    await loadCommands();

    // Start the ServerAPI.
    if (typeof startServerAPI === 'function') {
      startServerAPI().catch(error => {
        console.log(
          Rd + 'ServerAPI start failed: ' + error.message + R
        );
      });
    }

    // Registration MUST finish before WhatsApp starts.
    if (typeof startServerLifecycle === 'function') {
      try {
        await startServerLifecycle();
        serverReady = true;
      } catch (error) {
        console.log(
          Rd +
          'Server registration failed. WhatsApp startup blocked: ' +
          error.message +
          R
        );
        return;
      }
    } else {
      console.log(
        Rd + 'Server lifecycle is missing. WhatsApp startup blocked.' + R
      );
      return;
    }

    // Recover interrupted permanent disconnects before bot sessions start.
    try {
      await recoverPermanentDisconnects()
    } catch (error) {
      console.log(Rd + 'Permanent disconnect recovery failed. Bot startup blocked: ' + error.message + R);
      return;
    }

    // Start WhatsApp only after successful registration.
    if (!serverReady) return;

    try {
      await startWhatsApp();
    } catch (error) {
      console.log(
        Rd + 'WhatsApp start failed: ' + error.message + R
      );

      setTimeout(safeWhatsAppRestart, 5000);
    }
  }

  async function safeWhatsAppRestart() {
    if (!serverReady) return;

    try {
      await startWhatsApp();
    } catch (error) {
      console.log(
        Rd + 'WhatsApp restart failed: ' + error.message + R
      );

      setTimeout(safeWhatsAppRestart, 10000);
    }
  }

  return { safeStart };
}
