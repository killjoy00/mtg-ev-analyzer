// query-string 7 calls its decoder directly. The maintained decoder is ESM-only.
module.exports = require('uri-decoder').default;
