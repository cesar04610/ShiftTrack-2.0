' Apart from SyncTask so that a heavy video does not delay the notice of an order.
sub init()
  m.top.functionName = "work"
end sub

sub work()
  m.files = CreateObject("roFileSystem")
  m.port = CreateObject("roMessagePort")
  m.clock = CreateObject("roTimespan")
  m.failed = {}
  m.published = ""
  m.top.observeField("wanted", m.port)
  while true
    review()
    ' The system may delete a copy when it needs room: it is looked at again every so often.
    wait(15000, m.port)
  end while
end sub

function nameOf(promotion as object) as string
  if promotion.kind = "video" then return promotion.id + ".mp4"
  return promotion.id + ".webp"
end function

' cachefs survives turning the television off; tmp is the second option if it does not fit there.
function copyOf(name as string) as string
  for each place in ["cachefs:/", "tmp:/"]
    if m.files.Exists(place + name) then return place + name
  end for
  return ""
end function

sub review()
  wanted = m.top.wanted
  if wanted = invalid then return
  keep = { "lista.json": true }
  for each promotion in wanted
    keep[nameOf(promotion)] = true
  end for
  for each place in ["cachefs:/", "tmp:/"]
    for each name in m.files.GetDirectoryListing(place)
      own = Right(name, 4) = ".mp4" or Right(name, 5) = ".webp" or Right(name, 5) = ".part"
      if own and not keep.DoesExist(name) then DeleteFile(place + name)
    end for
  end for
  publish(wanted)
  ' Images first: they are light and there is something to show at once.
  for each kind in ["image", "video"]
    ' By index: publish() goes over the same array, and an array only keeps one "for each" at a time.
    for i = 0 to wanted.Count() - 1
      promotion = wanted[i]
      if promotion.kind = kind and copyOf(nameOf(promotion)) = ""
        if canTry(promotion.id)
          if download(promotion)
            publish(wanted)
          else
            m.failed[promotion.id] = m.clock.TotalSeconds()
          end if
        end if
        ' The list changed meanwhile: it starts again with the new one.
        if m.port.PeekMessage() <> invalid then return
      end if
    end for
  end for
end sub

' Not insisted on every few seconds: each attempt may spend megabytes.
function canTry(id as string) as boolean
  if not m.failed.DoesExist(id) then return true
  return m.clock.TotalSeconds() - m.failed[id] >= 120
end function

sub publish(wanted as object)
  ready = {}
  for each promotion in wanted
    path = copyOf(nameOf(promotion))
    if path <> "" then ready[promotion.id] = path
  end for
  text = FormatJson(ready)
  if text = m.published then return
  m.published = text
  m.top.ready = ready
end sub

function download(promotion as object) as boolean
  url = m.top.server + promotion.image
  if promotion.kind = "video" then url = url + "/video"
  for each place in ["cachefs:/", "tmp:/"]
    if fetch(url, place, nameOf(promotion)) then return true
  end for
  return false
end function

function fetch(url as string, place as string, name as string) as boolean
  part = place + name + ".part"
  request = CreateObject("roUrlTransfer")
  port = CreateObject("roMessagePort")
  request.SetMessagePort(port)
  request.SetUrl(url)
  if Left(url, 8) = "https://"
    request.SetCertificatesFile("common:/certs/ca-bundle.crt")
    request.InitClientCertificates()
  end if
  if not request.AsyncGetToFile(part) then return false
  msg = wait(300000, port)
  if type(msg) <> "roUrlEvent"
    request.AsyncCancel()
    DeleteFile(part)
    return false
  end if
  status = msg.GetResponseCode()
  size = 0
  info = m.files.Stat(part)
  if info <> invalid and info.size <> invalid then size = info.size
  expected = msg.GetResponseHeaders()["content-length"]
  complete = status = 200 and size > 0
  if complete and expected <> invalid then complete = size = expected.ToInt()
  if complete
    DeleteFile(place + name)
    complete = m.files.Rename(part, place + name)
  end if
  if not complete then DeleteFile(part)
  print "[descarga] "; name; " en "; place; " estado "; status; " bytes "; size; " completa "; complete
  return complete
end function
