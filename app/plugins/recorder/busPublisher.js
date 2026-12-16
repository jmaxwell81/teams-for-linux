const hub = require("../appbus/hub");

/**
 * The function the recorder hands its events to (see busEvents.js for what they look like): it passes them to AppBus
 * through the hub (a no-op when AppBus is off); recorder.publishToBus switches it off. Never throws.
 * @param {object} config - the recorder config (read on every call)
 * @returns {(msg: object) => void}
 */
function createBusPublisher(config) {
  return (msg) => {
    if (config.publishToBus === false) return;
    try {
      hub.emit("publish", msg);
    } catch (error) {
      console.warn("[Recorder] Bus publish failed", { code: error.code });
    }
  };
}

module.exports = { createBusPublisher };
