const { Platform } = require("obsidian");
const { Base } = require("anilink:legacy");
module.exports = Platform.isDesktop ? require("./runtime") : Base;
