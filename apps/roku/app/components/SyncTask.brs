' The same contract as the /tv page of Mostrador (apps/api/src/promotions.ts, /api/v1/screen).
sub init()
  m.top.functionName = "work"
end sub

sub work()
  m.server = m.top.server
  m.registry = CreateObject("roRegistrySection", "mostrador-tv")
  first = true
  while true
    link = readLink()
    if link = invalid
      pair()
    else
      ' Turned on without Internet: it starts with what it already had.
      if first then useSaved()
      if update(link) then sleep(10000) else sleep(5000)
    end if
    first = false
  end while
end sub

' The link belongs to one server: a test one is never presented to the real store.
function readLink() as object
  if not m.registry.Exists("link") then return invalid
  link = ParseJson(m.registry.Read("link"))
  if link = invalid then return invalid
  if link.server <> m.server then return invalid
  return link
end function

sub say(title as string, text as string, code = "" as string)
  m.top.notice = { title: title, text: text, code: code }
end sub

' data is invalid when there was no understandable answer; status is 0 without connection.
function ask(path as string, body = invalid as object, token = "" as string) as object
  request = CreateObject("roUrlTransfer")
  port = CreateObject("roMessagePort")
  request.SetMessagePort(port)
  request.SetUrl(m.server + "/api/v1/screen" + path)
  if Left(m.server, 8) = "https://"
    request.SetCertificatesFile("common:/certs/ca-bundle.crt")
    request.InitClientCertificates()
  end if
  request.RetainBodyOnError(true)
  request.EnableEncodings(true)
  request.AddHeader("Content-Type", "application/json")
  if token <> "" then request.AddHeader("Authorization", "Screen " + token)
  if body = invalid
    sent = request.AsyncGetToString()
  else
    sent = request.AsyncPostFromString(FormatJson(body))
  end if
  if not sent then return { status: 0, data: invalid }
  msg = wait(15000, port)
  if type(msg) <> "roUrlEvent"
    request.AsyncCancel()
    return { status: 0, data: invalid }
  end if
  status = msg.GetResponseCode()
  if status <= 0
    print "[sync] sin conexion: "; msg.GetFailureReason()
    return { status: 0, data: invalid }
  end if
  data = invalid
  text = msg.GetString()
  if text <> "" then data = ParseJson(text)
  return { status: status, data: data }
end function

sub pair()
  title = "Pantalla de promociones"
  answer = ask("/start", {})
  if answer.status <> 200 or answer.data = invalid
    print "[sync] start respondio "; answer.status
    if answer.status = 404
      say(title, "Mostrador todavía no tiene activada la pantalla de promociones. Se intenta de nuevo…")
      sleep(60000)
    else if answer.status = 429
      say(title, "Se pidieron muchos códigos. Se intenta de nuevo en un minuto…")
      sleep(60000)
    else
      say(title, "Sin conexión con Mostrador. Se intenta de nuevo…")
      sleep(10000)
    end if
    return
  end if
  code = answer.data.code
  token = answer.data.token
  say(title, "En Mostrador abre Promociones y escribe este código en «Vincular televisión».", Left(code, 3) + " " + Mid(code, 4))
  while true
    sleep(4000)
    answer = ask("/status", { token: token })
    if answer.status = 200 and answer.data <> invalid
      if answer.data.status = "expired" then return
      if answer.data.status = "linked"
        link = { server: m.server, branch: answer.data.branch_id, token: token }
        m.registry.Write("link", FormatJson(link))
        m.registry.Flush()
        print "[sync] vinculada"
        return
      end if
    end if
  end while
end sub

function update(link as object) as boolean
  answer = ask("/promotions?branch_id=" + link.branch, invalid, link.token)
  if answer.status = 200 and answer.data <> invalid
    data = answer.data
    m.top.answer = { offline: false, branch: data.branch, promotions: data.promotions, orders: data.orders, test: data.test }
    ' Orders are not kept: an old one must not sound when it is turned on.
    saved = FormatJson({ branch: data.branch, promotions: data.promotions })
    if saved <> m.saved
      if WriteAsciiFile("cachefs:/lista.json", saved) then m.saved = saved
    end if
    return true
  end if
  if answer.status = 401 and answer.data <> invalid
    if answer.data.code = "SCREEN_UNLINKED"
      print "[sync] desvinculada"
      m.registry.Delete("link")
      m.registry.Flush()
      DeleteFile("cachefs:/lista.json")
      m.saved = invalid
      m.top.answer = { offline: false, branch: "", promotions: [], orders: [], test: invalid }
      return true
    end if
  end if
  print "[sync] promociones respondio "; answer.status
  m.top.answer = { offline: true }
  return false
end function

sub useSaved()
  text = ReadAsciiFile("cachefs:/lista.json")
  if text = "" then return
  saved = ParseJson(text)
  if saved = invalid then return
  m.top.answer = { offline: false, branch: saved.branch, promotions: saved.promotions, orders: [], test: invalid }
end sub
