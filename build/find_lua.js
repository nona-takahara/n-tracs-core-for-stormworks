const { execSync } = require("child_process");

/** Lua 5.3 のコマンド名。なければ null */
function findLua() {
    for (const cmd of ["lua53", "lua5.3", "lua"]) {
        try {
            if (/Lua 5\.3/.test(execSync(`${cmd} -v`, { stdio: "pipe" }).toString())) return cmd;
        } catch { /* 次の候補へ */ }
    }
    return null;
}

module.exports = { findLua };
