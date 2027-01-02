dofile("res.build_info") -- ビルドで生成。バージョンのコメントを先頭に展開する
ADDON_NAME = "N-TRACS Soya Express Wayside Signals"
ADDON_SHORT_NAME = "SoyaExpress WS"
ADDON_VERSION = "v2.0.0-beta9"
CTC_VERSION = "SoyaWS-3"

error = error or function(message)
	debug.log("[N-TRACS] ERROR: " .. tostring(message))
end

dlog = function(message)
	debug.log("[N-TRACS] DEBUG: " .. tostring(message))
end

local soya_bridge = require("src.n_tracs_soyabridge.soya_bridge")
local sw = soya_bridge.new()
local apply_area_track = require("res.area_track")
local apply_signal = require("res.signal")
local apply_switch = require("res.switch")
local apply_signal_alias = require("res.signal_alias")
local apply_arc = require("res.arc")
local crossing_factory = require("res.crossing")
local apply_command = require("src.n_tracs_soyabridge.command")
local WebCtc = require("src.n_tracs_soyabridge.web_ctc")
local GameCtc = require("src.n_tracs_soyabridge.game_ctc")

apply_area_track(sw)
apply_signal(sw)
apply_switch(sw)
apply_signal_alias(sw)
apply_arc(sw)

local crossing = crossing_factory(sw)
local command_module = apply_command(sw)
sw.ctc = GameCtc.new(sw, require("res.ctc_layout"))
-- Web CTC は ARC の状態と窓を GameCtc から読むので、後に作る
sw.web = WebCtc.new(sw, CTC_VERSION, command_module.run_remote)

dofile("res.maplabel")

sw.default_area = 2

--@storm export
g_savedata = {
	recommendedSettings = property.checkbox("Start with no wind and damage", true),
	cheatBattery = property.checkbox("Enable cheat_battery feature", true),
	webCtc = property.checkbox("Enable Web CTC (local HTTP server)", false),
	-- ARCを停止している駅
	arcStopped = {},
}

--@storm export
function onCreate(is_world_create)
	if is_world_create and g_savedata.recommendedSettings then
		server.setGameSetting("vehicle_damage", false)
		server.setGameSetting("player_damage", false)
		server.setGameSetting("npc_damage", false)
		local starttile = server.getStartTile()
		local weather = server.getWeather(matrix.translation(starttile.x, starttile.y, starttile.z))
		server.setGameSetting("override_weather", true)
		server.setWeather(weather.fog, weather.rain, 0)
	end

	if not g_savedata.ui_id then
		AddMapLabels(0)
	end

	sw:restore_arc_running()
end

--@storm export
function onDestroy()
	local playerlist = server.getPlayers()
	local ui_id = g_savedata.ui_id
	if ui_id then
		for _, v in pairs(playerlist) do
			server.removeMapID(v.id, ui_id)
		end
	end
	g_savedata = nil
end

--@storm export
function onPlayerJoin(steam_id, name, peer_id, is_admin, is_auth)
	AddMapLabels(peer_id)
end

--@storm export
function onPlayerLeave(steam_id, name, peer_id, is_admin, is_auth)
	if g_savedata.ui_id then
		server.removeMapID(peer_id, g_savedata.ui_id)
	end
end

---[Stormworks] onTick function.
-- 1 Tickごとに呼び出されます.
--@storm export
function onTick()
	TickCounter = (TickCounter or 0) + 1

	-- 毎Tick実行しないとsignal_batを3に充電できない
	sw:charge_battery(g_savedata.cheatBattery)

	-- 1周期は6tick。車両の読取と配信は、それぞれほかの処理を混ぜないtickにする
	Phase = ((Phase or 0) + 1) % 6
	if Phase == 1 then
		-- 読取
		sw:get_vehicle_data(6)
		-- ゲーム内CTCの要求は、次の Core 演算で処理する
		sw.ctc:receive()
	elseif Phase == 2 then
		-- 在線検知の前半
		sw:search_axles()
	elseif Phase == 3 then
		-- 在線検知の後半と、Core への入力
		sw:before_process()
	elseif Phase == 4 then
		sw:process(6)
		crossing(6, sw)
		sw:before_broadcast(6)
		-- ARCはN-TRACSの演算が確定したあと、次の演算の前に動く
		sw:arc_process(6)
	elseif Phase == 5 then
		-- 車両とCTC卓への配信
		SendingSign = (SendingSign or -1) * -1
		sw:broadcast(SendingSign)
		sw.ctc:send()

		while #command_module.DELAY_ANNOUNE > 0 do
			local calls = table.remove(command_module.DELAY_ANNOUNE, 1)
			if type(calls) == "function" then
				calls()
			end
		end
	else
		-- Web CTC への配信。在線の情報は次の読取で消すので、その前に送る
		sw.web:tick(6)
	end
end

--@storm export
function httpReply(port, request, reply)
	sw.web:on_reply(port, request, reply)
end

---@diagnostic disable-next-line: lowercase-global
--@storm export
function onCustomCommand(full_message, peer_id, is_admin, is_auth, command, ...)
	if command == "?ntracs" or command == "?nt" then
		local args = { ... }
		if command_module.COMMANDS[args[1]] then
			local cmd = command_module.COMMANDS[args[1]]
			if (not cmd.admin or (cmd.admin and is_admin)) and (not cmd.auth or (cmd.auth and is_auth)) then
				cmd.command(args, is_admin, is_auth, peer_id)
			end
		else
			command_module.Announce(
				"ERROR! " .. ADDON_SHORT_NAME .. " command '" .. tostring(args[1]) .. "' is not found", peer_id)
		end
	end

	if command == "?help" then
		command_module.Announce("For more help, use ?nt help", peer_id)
	end
end

--@storm export
function onVehicleLoad(vehicle_id)
	sw:load_vehicle(vehicle_id)
end

--@storm export
function onVehicleDespawn(vehicle_id)
	sw:despawn_vehicle(vehicle_id)
end

--@storm export
function onButtonPress(vehicle_id, peer_id, button_name)
	if button_name == "N-TRACS RESET" then
		sw:load_vehicle(vehicle_id)
	end

	sw.ctc:on_button(vehicle_id, button_name)
end
