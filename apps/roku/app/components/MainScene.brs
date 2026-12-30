sub init()
  for each id in ["video", "slideA", "slideB", "posterA", "posterB", "notice", "noticeTitle", "noticeCode", "noticeText", "order", "orderTitle", "orderNumber", "chime", "fadeA", "fadeB", "valuesA", "valuesB", "arrive", "turn", "settle", "second"]
    m[id] = m.top.findNode(id)
  end for
  m.noticeTitle.font.size = 78
  m.noticeCode.font.size = 250
  m.noticeText.font.size = 42
  m.orderTitle.font.size = 130
  m.clock = CreateObject("roTimespan")

  ' Carousel: front and coming are "", "A", "B" or "video".
  m.promotions = []
  m.ready = {}
  m.branch = ""
  m.known = false
  m.last = ""
  m.shown = ""
  m.front = ""
  m.coming = ""
  m.comingSlide = invalid

  ' Orders: key ("#12" or the moment of a test) and until when it is shown.
  m.waiting = []
  m.until = {}
  m.sounded = -100
  m.drawn = ""

  m.posterA.observeField("loadStatus", "onPosterA")
  m.posterB.observeField("loadStatus", "onPosterB")
  m.video.observeField("state", "onVideo")
  m.chime.observeField("state", "onChime")
  m.turn.observeField("fire", "advance")
  m.settle.observeField("fire", "settled")
  m.second.observeField("fire", "showOrders")
  m.second.control = "start"
end sub

sub start()
  say("Pantalla de promociones", "Conectando…")
  m.download = CreateObject("roSGNode", "DownloadTask")
  m.download.server = m.top.server
  m.download.observeField("ready", "onReady")
  m.download.control = "RUN"
  m.sync = CreateObject("roSGNode", "SyncTask")
  m.sync.server = m.top.server
  m.sync.observeField("notice", "onNotice")
  m.sync.observeField("answer", "onAnswer")
  m.sync.control = "RUN"
end sub

sub say(title as string, text as string, code = "" as string)
  m.noticeTitle.text = title
  m.noticeCode.text = code
  m.noticeText.text = text
  if code = "" then m.noticeText.translation = [260, 470] else m.noticeText.translation = [260, 700]
  m.notice.visible = true
end sub

sub onNotice()
  notice = m.sync.notice
  if m.shown = "" then say(notice.title, notice.text, notice.code)
end sub

sub onAnswer()
  answer = m.sync.answer
  if answer.offline
    if m.shown = "" and not m.known then say("Pantalla de promociones", "Sin conexión con Mostrador. Se intenta de nuevo…")
    return
  end if
  m.known = answer.branch <> ""
  m.branch = answer.branch
  m.promotions = answer.promotions
  if FormatJson(m.promotions) <> m.asked
    m.asked = FormatJson(m.promotions)
    m.download.wanted = m.promotions
  end if
  setWaiting(answer.orders, answer.test)
  refresh()
end sub

sub onReady()
  m.ready = m.download.ready
  refresh()
end sub

function find(id as string) as integer
  for i = 0 to m.promotions.Count() - 1
    if m.promotions[i].id = id then return i
  end for
  return -1
end function

function playable() as integer
  total = 0
  for each slide in m.promotions
    if m.ready.DoesExist(slide.id) then total++
  end for
  return total
end function

' The one on screen finishes its time; if it was removed, the next one enters now.
sub refresh()
  if m.video.loop and playable() > 1 then m.video.loop = false
  listed = false
  if m.shown <> "" then listed = find(m.shown) >= 0
  if not listed and m.comingSlide <> invalid then listed = find(m.comingSlide.id) >= 0
  if not listed then advance()
end sub

sub advance()
  m.turn.control = "stop"
  if m.coming = "video" then stopVideo()
  m.coming = ""
  m.comingSlide = invalid
  from = -1
  if m.last <> "" then from = find(m.last)
  slide = invalid
  total = m.promotions.Count()
  for i = 1 to total
    candidate = m.promotions[(from + i) mod total]
    if m.ready.DoesExist(candidate.id)
      slide = candidate
      exit for
    end if
  end for
  if slide = invalid
    clear()
    if total > 0
      say("Pantalla de promociones", "Descargando las promociones…")
    else if m.known
      say(m.branch, "Todavía no hay promociones. Agrégalas en Mostrador, en Promociones.")
    end if
    return
  end if
  m.last = slide.id
  if slide.id = m.shown and slide.kind = "image"
    schedule(slide.seconds)
    return
  end if
  m.comingSlide = slide
  path = m.ready[slide.id]
  if slide.kind = "video"
    m.coming = "video"
    stopVideo()
    content = CreateObject("roSGNode", "ContentNode")
    content.url = path
    content.streamFormat = "mp4"
    m.video.content = content
    m.video.loop = playable() = 1
    m.video.visible = true
    m.video.control = "play"
    ' One that never starts must not stop the rest.
    schedule(15)
  else
    m.coming = "A"
    if m.front = "A" then m.coming = "B"
    poster = m["poster" + m.coming]
    poster.uri = ""
    poster.uri = path
    if poster.loadStatus = "ready"
      appear()
    else
      schedule(15)
    end if
  end if
end sub

sub schedule(seconds as float)
  m.turn.control = "stop"
  m.turn.duration = seconds
  m.turn.control = "start"
end sub

sub onPosterA()
  onPoster("A")
end sub
sub onPosterB()
  onPoster("B")
end sub
sub onPoster(which as string)
  if m.coming <> which then return
  status = m["poster" + which].loadStatus
  if status = "ready"
    appear()
  else if status = "failed"
    print "[imagen] no se pudo abrir "; m.comingSlide.id
    schedule(3)
  end if
end sub

sub onVideo()
  state = m.video.state
  print "[video] "; state
  if state = "playing" and m.coming = "video"
    appear()
  else if state = "finished"
    if m.coming = "" and m.front = "video" then advance()
  else if state = "error"
    print "[video] error "; m.video.errorCode; " "; m.video.errorMsg
    if m.coming = "video" or (m.coming = "" and m.front = "video") then schedule(3)
  end if
end sub

sub stopVideo()
  m.video.control = "stop"
end sub

' The new one is complete behind: images are over the video, and B is over A.
sub appear()
  slide = m.comingSlide
  old = m.front
  m.front = m.coming
  m.coming = ""
  m.comingSlide = invalid
  m.shown = slide.id
  if m.front = "video"
    if old = "A" or old = "B" then fade(old, 1, 0)
  else if m.front = "A" and old = "B"
    m.fadeA.control = "stop"
    m.slideA.opacity = 1
    fade("B", 1, 0)
  else
    fade(m.front, 0, 1)
  end if
  m.notice.visible = false
  m.settle.control = "stop"
  m.settle.control = "start"
  if m.front = "video"
    ' It goes on when it ends; the timer is only in case it freezes.
    if m.video.loop then m.turn.control = "stop" else schedule(slide.seconds + 10)
  else
    schedule(slide.seconds)
  end if
  print "[carrusel] "; slide.kind; " "; slide.id
end sub

sub fade(which as string, from as float, target as float)
  m["fade" + which].control = "stop"
  m["values" + which].keyValue = [from, target]
  m["fade" + which].control = "start"
end sub

' After the change, what was left behind gives back its memory and the decoder.
sub settled()
  for each which in ["A", "B"]
    if m.front <> which and m.coming <> which
      m["fade" + which].control = "stop"
      m["slide" + which].opacity = 0
      m["poster" + which].uri = ""
    end if
  end for
  if m.front <> "video" and m.coming <> "video"
    stopVideo()
    m.video.visible = false
  end if
end sub

sub clear()
  m.settle.control = "stop"
  m.front = ""
  m.coming = ""
  m.shown = ""
  m.last = ""
  settled()
end sub

' New online orders, over the promotions and with a sound.
sub setWaiting(orders as object, test as dynamic)
  before = {}
  for each key in m.waiting
    before[key] = true
  end for
  now = m.clock.TotalSeconds()
  m.waiting = []
  until = {}
  fresh = false
  keys = []
  for each number in orders
    keys.Push("#" + number.ToStr())
  end for
  if test <> invalid then keys.Push(test)
  for each key in keys
    if m.until.DoesExist(key)
      until[key] = m.until[key]
    else if Left(key, 1) = "#"
      until[key] = now + 60
    else
      until[key] = now + 15
    end if
    if not before.DoesExist(key) then fresh = true
    m.waiting.Push(key)
  end for
  m.until = until
  ' A new one sounds at once.
  if fresh then m.sounded = -100
  showOrders()
end sub

sub showOrders()
  now = m.clock.TotalSeconds()
  active = []
  numbers = []
  for each key in m.waiting
    if m.until[key] > now
      active.Push(key)
      if Left(key, 1) = "#" then numbers.Push(key)
    end if
  end for
  drawn = active.Join(" ")
  if drawn <> m.drawn
    m.drawn = drawn
    if active.Count() = 0
      m.order.visible = false
      if m.video.state = "paused" then m.video.control = "resume"
      return
    end if
    if numbers.Count() = 0
      m.orderTitle.text = "Aviso de prueba"
      m.orderNumber.text = "Mostrador"
      size = 220
    else if numbers.Count() = 1
      m.orderTitle.text = "Pedido nuevo"
      m.orderNumber.text = numbers[0]
      size = 480
    else
      m.orderTitle.text = "Pedidos nuevos"
      m.orderNumber.text = numbers.Join("  ")
      size = 240
      if numbers.Count() > 3 then size = 130
      if numbers.Count() > 6
        m.orderNumber.text = numbers.Count().ToStr()
        size = 480
      end if
    end if
    m.orderNumber.font.size = size
    m.order.visible = true
    m.arrive.control = "start"
    print "[aviso] "; m.orderTitle.text; " "; m.orderNumber.text
  end if
  if active.Count() > 0 and now - m.sounded >= 10
    m.sounded = now
    m.chime.control = "play"
  end if
end sub

sub onChime()
  print "[sonido] "; m.chime.state
end sub
