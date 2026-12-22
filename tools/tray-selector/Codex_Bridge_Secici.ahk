#Requires AutoHotkey v2.0
#SingleInstance Force
Persistent

; Codex Bridge Secici - AutoHotkey v2
; Bu arac yalnizca kullanicinin kurulu Bridge yonetim betiklerini cagirir.
; Codex / VS Code / Chrome gibi diger uygulamalarin sureclerini sonlandirmaz.

BridgeHome := EnvGet("LOCALAPPDATA") "\CodexTelegramBridge"
BridgeApp := BridgeHome "\app"
BridgeControl := BridgeApp "\scripts\Set-BridgeAutostart.ps1"
BridgeStatus := BridgeApp "\scripts\Get-BridgeStatus.ps1"
TrayShortcut := A_Startup "\CodexBridgeSecici.lnk"
PowerShellExe := A_WinDir "\System32\WindowsPowerShell\v1.0\powershell.exe"

Busy := false
StatusItem := "Durum: kontrol ediliyor..."

Tray := A_TrayMenu
Tray.Delete()
Tray.Add(StatusItem, (*) => 0)
Tray.Disable(StatusItem)
Tray.Add()
Tray.Add("▶ Bridge'i Başlat", (*) => ChangeBridge("Start"))
Tray.Add("■ Bridge'i Durdur", (*) => ChangeBridge("Stop"))
Tray.Add("↻ Bridge'i Yeniden Başlat", (*) => ChangeBridge("Restart"))
Tray.Add()
Tray.Add("⟳ Durumu Yenile", RefreshState)
Tray.Add("▣ Bridge Klasörünü Aç", OpenBridgeFolder)
Tray.Add("⚙ Windows Başlangıç Görevleri", OpenTaskScheduler)
Tray.Add()
Tray.Add("Seçici Windows ile açılsın", ToggleTrayStartup)
Tray.Add()
Tray.Add("✖ Çıkış (sadece seçici)", (*) => ExitApp())
Tray.Default := "⟳ Durumu Yenile"
Tray.ClickCount := 2

UpdateStartupCheck()
RefreshState()
SetTimer(RefreshState, 15000)

GetBridgeState() {
    global BridgeStatus
    try {
        status := PowerShellLiteral(BridgeStatus)
        code := RunProbe('$s = & ' status ' | ConvertFrom-Json; '
            'if ($s.status -eq "running" -and $s.processAlive -eq $true) { exit 10 }; '
            'if ($s.status -eq "stopped" -or $s.status -eq "not_running") { exit 11 }; exit 12')
        return code = 10 ? "running" : code = 11 ? "stopped" : "unknown"
    } catch {
        return "unknown"
    }
}

PowerShellLiteral(value) {
    return "'" StrReplace(value, "'", "''") "'"
}

RunProbe(script) {
    global PowerShellExe
    ; Use UTF-16LE as required by PowerShell -EncodedCommand. Exit codes carry
    ; status only; no temporary output files or raw process text are exposed.
    input := Buffer((StrLen(script) + 1) * 2, 0)
    StrPut(script, input, "UTF-16")
    encodedChars := 0
    flags := 0x40000001 ; BASE64 without line breaks
    if !DllCall("Crypt32\CryptBinaryToStringW", "Ptr", input, "UInt", StrLen(script) * 2,
        "UInt", flags, "Ptr", 0, "UInt*", &encodedChars)
        throw Error("Durum sorgusu kodlanamadı.")
    output := Buffer(encodedChars * 2)
    if !DllCall("Crypt32\CryptBinaryToStringW", "Ptr", input, "UInt", StrLen(script) * 2,
        "UInt", flags, "Ptr", output, "UInt*", &encodedChars)
        throw Error("Durum sorgusu kodlanamadı.")
    return RunWait('"' PowerShellExe '" -NoProfile -NonInteractive -EncodedCommand ' StrGet(output, "UTF-16"), , "Hide")
}

RestartReady() {
    global BridgeStatus, BridgeControl
    return RunProbe('$s = & ' PowerShellLiteral(BridgeStatus) ' | ConvertFrom-Json; '
        '$t = & ' PowerShellLiteral(BridgeControl) ' -Action Status | ConvertFrom-Json; '
        'if ($t.state -eq "Ready" -and $t.principalVerified -eq $true '
        '-and $s.status -in @("stopped","not_running") -and $s.processAlive -ne $true '
        '-and (!$s.supervisor -or ($s.supervisor.status -in @("stopped","not_running") '
        '-and $s.supervisor.processAlive -ne $true))) { exit 10 }; exit 12') = 10
}

WaitForRestartReady() {
    started := A_TickCount
    while A_TickCount - started < 15000 {
        if RestartReady()
            return true
        Sleep(300)
    }
    return false
}

RefreshState(*) {
    global Busy, Tray, StatusItem
    if Busy
        return
    state := GetBridgeState()
    if (state = "running") {
        label := "● Bridge: ÇALIŞIYOR"
        A_IconTip := "Codex Bridge - Çalışıyor"
        Tray.Disable("▶ Bridge'i Başlat")
        Tray.Enable("■ Bridge'i Durdur")
        Tray.Enable("↻ Bridge'i Yeniden Başlat")
    } else if (state = "stopped") {
        label := "○ Bridge: DURDU"
        A_IconTip := "Codex Bridge - Durduruldu"
        Tray.Enable("▶ Bridge'i Başlat")
        Tray.Disable("■ Bridge'i Durdur")
        Tray.Disable("↻ Bridge'i Yeniden Başlat")
    } else {
        label := "? Bridge: DURUM BELİRSİZ"
        A_IconTip := "Codex Bridge - Durum doğrulanamadı"
        ; Belirsiz durumda da kullancinin guvenli yonetim betigine erismesine izin ver.
        Tray.Enable("▶ Bridge'i Başlat")
        Tray.Enable("■ Bridge'i Durdur")
        Tray.Enable("↻ Bridge'i Yeniden Başlat")
    }
    if (label != StatusItem) {
        Tray.Rename(StatusItem, label)
        StatusItem := label
    }
    Tray.Disable(StatusItem)
}

ChangeBridge(action) {
    global Busy, BridgeControl, PowerShellExe
    if Busy
        return
    if !FileExist(BridgeControl) {
        notice := "Bridge yönetim betiği bulunamadı:`n" BridgeControl "`n`nÖnce kurulu Bridge dizinini kontrol et."
        MsgBox(notice, "Codex Bridge", "Iconx")
        return
    }
    if (action = "Stop" || action = "Restart") {
        if (action = "Stop")
            prompt := "Bridge durdurulacak ve Telegram'dan cevap veremeyecek.`nAktif görev varsa kesilebilir. Devam edilsin mi?"
        else
            prompt := "Bridge yeniden başlatılacak. Aktif görev varsa kesilebilir. Devam edilsin mi?"
        if MsgBox(prompt, "Codex Bridge", "YesNo Icon!") != "Yes"
            return
    }
    Busy := true
    try {
        if (action = "Restart") {
            code := InvokeBridge("Stop")
            if (code = 0) {
                if !WaitForRestartReady() {
                    MsgBox("Bridge ve zamanlanmış görevin durduğu doğrulanamadı. Başlatma isteği gönderilmedi.",
                        "Codex Bridge", "Iconx")
                    return
                }
                code := InvokeBridge("Start")
            }
        } else {
            code := InvokeBridge(action)
        }
        Sleep(1000)
        if (code = 0) {
            if (action = "Start")
                message := "Başlatma komutu gönderildi."
            else if (action = "Stop")
                message := "Durdurma komutu tamamlandı."
            else
                message := "Yeniden başlatma isteği gönderildi."
            TrayTip(message "`nDurum kısa süre içinde güncellenecek.", "Codex Bridge", "Iconi")
        } else {
            notice := "Yönetim betiği hata kodu " code " döndürdü.`nBridge'in durumunu tekrar kontrol et veya yönetim betiğini PowerShell'de çalıştır."
            MsgBox(notice, "Codex Bridge", "Iconx")
        }
    } catch as err {
        MsgBox("İşlem başarısız:`n" err.Message, "Codex Bridge", "Iconx")
    } finally {
        Busy := false
        RefreshState()
    }
}

InvokeBridge(action) {
    global PowerShellExe, BridgeControl
    ; -File ile argüman geciriyoruz; shell e dogrudan kullanici metni eklemiyoruz.
    cmd := '"' PowerShellExe '" -NoProfile -NonInteractive -File "' BridgeControl '" -Action ' action
    return RunWait(cmd, , "Hide")
}

OpenBridgeFolder(*) {
    global BridgeHome
    if !DirExist(BridgeHome) {
        MsgBox("Bridge dizini bulunamadı:`n" BridgeHome, "Codex Bridge", "Iconx")
        return
    }
    Run('explorer.exe "' BridgeHome '"')
}

OpenTaskScheduler(*) {
    Run("taskschd.msc")
}

ToggleTrayStartup(*) {
    global TrayShortcut
    try {
        if FileExist(TrayShortcut) {
            FileDelete(TrayShortcut)
        } else {
            shell := ComObject("WScript.Shell")
            link := shell.CreateShortcut(TrayShortcut)
            if A_IsCompiled {
                link.TargetPath := A_ScriptFullPath
                link.Arguments := ""
            } else {
                link.TargetPath := A_AhkPath
                link.Arguments := '"' A_ScriptFullPath '"'
            }
            link.WorkingDirectory := A_ScriptDir
            link.Description := "Codex Bridge sistem tepsisi seçicisi"
            link.Save()
        }
        UpdateStartupCheck()
    } catch as err {
        MsgBox("Seçicinin Windows başlangıcı değiştirilemedi:`n" err.Message, "Codex Bridge", "Iconx")
    }
}

UpdateStartupCheck() {
    global Tray, TrayShortcut
    label := "Seçici Windows ile açılsın"
    if FileExist(TrayShortcut)
        Tray.Check(label)
    else
        Tray.Uncheck(label)
}
