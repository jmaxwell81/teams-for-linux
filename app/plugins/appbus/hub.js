"use strict";

const { EventEmitter } = require("node:events");

/**
 * A process-wide emitter that decouples plugins from AppBus. A plugin (the recorder) emits "publish" with { type, data } and
 * the appbus plugin, when it is running, forwards it to the bus; with AppBus off nothing listens and the emit is a no-op.
 * AppBus emits "event" with each accepted bus event that is not a notification (calendar.event.current, ...), for plugins
 * that react to another app. Neither side requires the other to be loaded or to have started first.
 */
module.exports = new EventEmitter();
