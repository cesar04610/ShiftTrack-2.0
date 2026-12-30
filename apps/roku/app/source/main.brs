sub Main()
  screen = CreateObject("roSGScreen")
  port = CreateObject("roMessagePort")
  screen.SetMessagePort(port)
  scene = screen.CreateScene("MainScene")
  screen.Show()
  config = ParseJson(ReadAsciiFile("pkg:/source/config.json"))
  scene.server = config.server
  ' Nobody touches the remote for days: without this the screensaver would cover the images.
  manager = CreateObject("roAppManager")
  while true
    msg = wait(60000, port)
    if type(msg) = "roSGScreenEvent"
      if msg.isScreenClosed() then return
    end if
    manager.UpdateLastKeyPressTime()
  end while
end sub
