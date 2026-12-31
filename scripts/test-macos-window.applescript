-- Usage: osascript scripts/test-macos-window.applescript <PID of the running QA app>
on run argv
	if (count argv) is not 1 then error "Supply the PID of the running PiiiN window QA app."
	set qaPID to (item 1 of argv) as integer
	tell application "System Events"
		set qa to a reference to (first application process whose unix id is qaPID)
		if bundle identifier of qa is not "com.kyoungpin.piiin.window-qa" then error "Expected the isolated PiiiN window QA app."
		set frontmost of qa to true
	end tell

	my waitForMain(qa, "focused")
	log "Closing with the red button"
	tell application "System Events" to click (first button of window "PiiiN" of qa whose subrole is "AXCloseButton")
	my waitForMain(qa, "closed")
	my showMain(qa)
	my showMain(qa)

	log "Minimizing and restoring"
	tell application "System Events" to click (first button of window "PiiiN" of qa whose subrole is "AXMinimizeButton")
	my waitForMain(qa, "minimized")
	my showMain(qa)

	log "Closing with the Command-W menu item"
	tell application "System Events"
		set fileMenu to a reference to menu bar item "File" of menu bar 1 of qa
		click fileMenu
		-- Press the target process's Command-W menu item without sending global keystrokes.
		set closeItem to a reference to (first menu item of menu 1 of fileMenu whose value of attribute "AXMenuItemCmdChar" is "W")
		if value of attribute "AXMenuItemCmdModifiers" of closeItem is not 0 then error "Expected Command-W."
		click closeItem
	end tell
	my waitForMain(qa, "closed")
	my showMain(qa)
	my waitForContent(qa)
	return "PASS: red close and Command-W menu actions, reopen, repeated selection, restore from minimized, and app content"
end run

on showMain(qa)
	log "Selecting Window > Show PiiiN"
	tell application "System Events"
		set windowMenu to a reference to menu bar item "Window" of menu bar 1 of qa
		click windowMenu
		click menu item "Show PiiiN" of menu 1 of windowMenu
	end tell
	my waitForMain(qa, "focused")
end showMain

on waitForMain(qa, expected)
	repeat 50 times
		tell application "System Events"
			set mainCount to count (windows of qa whose name is "PiiiN")
			if mainCount is 0 and expected is "closed" then return
			if mainCount is 1 and expected is not "closed" then
				set minimized to value of attribute "AXMinimized" of window "PiiiN" of qa
				if minimized and expected is "minimized" then return
				if (not minimized) and expected is "focused" then
					if frontmost of qa and value of attribute "AXMain" of window "PiiiN" of qa then
						if (get value of attribute "AXFocusedWindow" of qa) is (get window "PiiiN" of qa) then return
					end if
				end if
			end if
		end tell
		delay 0.2
	end repeat
	error "Expected the PiiiN main window to be " & expected
end waitForMain

on waitForContent(qa)
	repeat 50 times
		tell application "System Events"
			set windowContents to (get entire contents of window "PiiiN" of qa)
			repeat with elementRef in windowContents
				if role of elementRef is "AXWebArea" then
					set webContents to (get entire contents of elementRef)
					repeat with childRef in webContents
						if role of childRef is "AXButton" then
							if name of childRef is not in {missing value, ""} or description of childRef is not in {missing value, ""} then return
						end if
					end repeat
				end if
			end repeat
		end tell
		delay 0.2
	end repeat
	error "Expected a named button in the reopened PiiiN web view."
end waitForContent
