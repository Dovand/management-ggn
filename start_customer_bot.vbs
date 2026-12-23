Set shell = CreateObject("WScript.Shell")
shell.CurrentDirectory = "d:\DOVAN\program\DASHBOARD"
exitCode = shell.Run("""C:\Program Files\nodejs\node.exe"" ""d:\DOVAN\program\DASHBOARD\customer_bot.js""", 0, True)
WScript.Quit exitCode
