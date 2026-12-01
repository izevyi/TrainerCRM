const { EventEmitter } = require("node:events");
const { appendFileSync, unlinkSync } = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");
const tls = require("node:tls");

const connect = tls.connect;
tls.connect = function (options, ...args) {
  if (options?.host !== "smtp.mail.selcloud.ru") return connect.call(this, options, ...args);

  const mailbox = process.env.RESET_TEST_MAILBOX;
  const socket = new EventEmitter();
  let readingMessage = false;
  socket.setTimeout = () => socket;
  socket.destroy = () => socket;
  socket.write = (data) => {
    let code = 250;
    if (readingMessage) {
      try {
        unlinkSync(mailbox + ".reject-next");
        code = 451;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      const message = code === 250 ? String(data) : null;
      appendFileSync(mailbox, JSON.stringify({ code, message }) + "\n", { mode: 0o600 });
      readingMessage = false;
    } else if (data.startsWith("AUTH PLAIN ")) {
      code = 235;
    } else if (data === "DATA\r\n") {
      code = 354;
      readingMessage = true;
    } else if (data === "QUIT\r\n") {
      code = 221;
    }
    setImmediate(() => socket.emit("data", Buffer.from(code + " fixture\r\n")));
    return true;
  };
  setImmediate(() => socket.emit("data", Buffer.from("220 fixture\r\n")));
  return socket;
};
syncBuiltinESMExports();
