Set shell = CreateObject("WScript.Shell")
shell.CurrentDirectory = "d:\DOVAN\program\DASHBOARD"
exitCode = shell.Run("""C:\Program Files\nodejs\node.exe"" ""d:\DOVAN\program\DASHBOARD\modem_service.js""", 0, True)
WScript.Quit exitCode
