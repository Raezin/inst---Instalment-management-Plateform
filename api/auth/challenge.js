const walletAuth = require("./[action]");

module.exports = (req, res) => {
  return walletAuth(req, res, "challenge");
};
