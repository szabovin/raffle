# Raffle

Draw a random playing order for a group. The big screen shows a QR code, everyone scans it with their phone and types their name, then the host presses **Start the raffle**. Each phone gets its own number (tap to reveal), and the big screen fills in the order as people reveal.

Live: https://szabovin.github.io/raffle/

- Open the page on the TV/laptop: that is the host. Keep that tab open during the game.
- Phones connect straight to the host browser (WebRTC via [PeerJS](https://peerjs.com); its free public server only introduces them). No account and no backend.
- The host keeps its state in the browser, so reloading the TV page keeps the room, the players and the drawn numbers. Phones reconnect by themselves and keep their ticket.
- **Add offline player**: for someone without a working phone. Their name and number are shown on the big screen straight away (marked 📵).
- **Latecomers**: anyone who scans after the draw goes on a late list. **Extra draw for latecomers** gives them the next numbers (e.g. #8–10) in random order. It can be repeated; offline players added after the draw join the late list too.
- **New round** re-draws everyone (latecomers included); **New room** makes a new QR code.
- The shuffle uses `crypto.getRandomValues` (Fisher–Yates, unbiased).

Vendored: `vendor/peerjs.min.js` (PeerJS 1.5.4, MIT) and `vendor/qrcode.js` (qrcode-generator 1.4.4, MIT).
