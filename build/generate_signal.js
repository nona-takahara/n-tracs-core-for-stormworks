function generateSignal(obj) {
    const out = [];
    const controlsMap = buildControlsMap(obj);
    out.push('local SignalRoute = require("src.n_tracs_core.switch.signal_route")');
    out.push('local SwitchRoute = require("src.n_tracs_core.signal.switch_route")');
    out.push('local RouteDirection = require("src.n_tracs_core.signal.route_direction")');
    out.push('local u = require("res.utils")');
    out.push("---@param s SoyaBridge");
    out.push("return function(s)");
    out.push("local cas,cs,sr,col=s.create_auto_signal,s.create_signal,SwitchRoute.new,s.create_opening_lever");

    Object.entries(obj).forEach(([name, data]) => {
        out.push(leverLuaCode(name, data, controlsMap[name] || []));
    });

    out.push(overrunChecksLuaCode(obj));
    out.push("end");
    return out.join("\n") + "\n";
}

// 過走余裕の防護がないかを調べる表。過走余裕を持つ進路のてこごとに、
// その先へ出る進路(着点が発点)が過走余裕の区間を使う組を並べる。判定は res/utils.lua の unprotected。
function overrunChecksLuaCode(obj) {
    const levers = Object.entries(obj).filter(([, d]) => d.auto !== true && d.opening_lever !== true);
    const entries = new Map();
    for (const [name, data] of levers) {
        const overrun = data.overrun_lock || [];
        if (overrun.length === 0) continue;
        const onward = [];
        for (const [next, d] of levers) {
            if (d.start !== data.destination) continue;
            for (const track of [...(d.route_lock || []), d.destination]) {
                if (overrun.includes(track)) onward.push(`"${next}","${track}"`);
            }
        }
        entries.set(name, `["${name}"]={${onward.join(",")}}`);
    }
    return `s.nt.overrun_checks={${[...entries.values()].join(",")}}`;
}

function leverLuaCode(name, data, controls) {
    if (data.opening_lever === true) {
        return openingLeverLuaCode(name, data);
    }
    if (data.auto === true) {
        return autoLeverLuaCode(name, data);
    }
    return absoluteLeverLuaCode(name, data, controls);
}

function openingLeverLuaCode(name, data) {
    const overrunLockMake = (data.overrun_lock || []).map((v) => `"${v}"`);
    return "col(s," +
        `"${name}",` +
        `RouteDirection.${capitalize(data.direction)},` +
        `{${overrunLockMake.join(",")}},` +
        `{${switchesLuaCode(data)}}` +
        ")";
}

function switchesLuaCode(data) {
    return (data.switches || []).map((v) => `sr("${v.sw}",SignalRoute.${capitalize(v.t)})`).join(",");
}

function absoluteLeverLuaCode(name, data, controls) {
    const routeLockMake = (data.route_lock || []).map((v) => `"${v}"`);
    const overrunLockMake = (data.overrun_lock || []).map((v) => `"${v}"`);
    const signalTrackMake = (data.signal_track || []).map((v) => `"${v}"`);
    const approachTrackMake = (data.approach_track || []).map((v) => `"${v}"`);
    // 接近鎖錠の区間がなく、時素があれば、保留鎖錠にする
    const stickLock = approachTrackMake.length === 0 && data.approach_lock_time > 0;
    const closingTrackMake = (data.closing_track || []).map((v) => `"${v}"`);
    // extra_controls: TOML外のてこ（TrafficDirectionLeverなど）を総括制御対象に追加する。
    // DFSの循環検出対象外のため、循環チェックは行われない（リーフノードであることが前提）。
    const allControls = [...new Set([...controls, ...(data.extra_controls || [])])];
    const controlsMake = allControls.map((v) => `"${v}"`);

    return "cs(s," +
        `"${name}",` +
        `"${data.start}",` +
        `"${data.destination}",` +
        `{${switchesLuaCode(data)}},` +
        `{${routeLockMake.join(",")}},` +
        `{${overrunLockMake.join(",")}},` +
        `{${signalTrackMake.join(",")}},` +
        `RouteDirection.${capitalize(data.direction)},` +
        `{${approachTrackMake.join(",")}},` +
        `${data.approach_lock_time},` +
        `${data.overrun_lock_time},` +
        `${data.overrun_lock_fallback === true},` +
        `{${controlsMake.join(",")}},` +
        `${data.update_callback}` +
        // 使わない進路では、引数を省く
        (stickLock || closingTrackMake.length > 0 ? `,${stickLock},{${closingTrackMake.join(",")}}` : "") +
        ")";
}

function autoLeverLuaCode(name, data) {
    const signalTrackMake = (data.signal_track || []).map((v) => `"${v}"`);
    return "cas(s," +
        `"${name}",` +
        `{${signalTrackMake.join(",")}},` +
        `RouteDirection.${capitalize(data.direction)},` +
        `{${switchesLuaCode(data)}},` +
        `${data.update_callback}` +
        ")";
}

function capitalize(str) {
    if (!str || typeof str !== "string") {
        return str;
    }
    return str.charAt(0).toUpperCase() + str.slice(1);
}

function detectControlsCycle(controlsMap) {
    // DFS cycle detection on the controls directed graph.
    // Build-time check guarantees setInput propagation cannot loop infinitely at runtime.
    const WHITE = 0, GRAY = 1, BLACK = 2;
    const color = {};
    const cycles = [];
    Object.keys(controlsMap).forEach(k => color[k] = WHITE);

    function dfs(node, path) {
        color[node] = GRAY;
        for (const neighbor of (controlsMap[node] || [])) {
            if (color[neighbor] === GRAY) {
                cycles.push(`controls に循環が検出されました: ${[...path, node, neighbor].join(" -> ")}`);
            }
            if (color[neighbor] === WHITE) {
                dfs(neighbor, [...path, node]);
            }
        }
        color[node] = BLACK;
    }

    Object.keys(controlsMap).forEach(k => {
        if (color[k] === WHITE) dfs(k, []);
    });

    if (cycles.length > 0) {
        throw new Error(cycles.join("\n"));
    }
}

function buildControlsMap(obj) {
    const controlsMap = {};
    Object.keys(obj).forEach((name) => {
        controlsMap[name] = [];
    });
    Object.entries(obj).forEach(([targetName, data]) => {
        const controllers = data.controlled_by || [];
        controllers.forEach((controllerName) => {
            controlsMap[controllerName] = controlsMap[controllerName] || [];
            controlsMap[controllerName].push(targetName);
        });
    });
    return controlsMap;
}

module.exports = { generateSignal, buildControlsMap, detectControlsCycle };
