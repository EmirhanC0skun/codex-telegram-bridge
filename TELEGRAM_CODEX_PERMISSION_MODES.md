# Telegram Codex izin modları

Telegram kullanıcı/sohbet izin listesi, proje/sohbet seçimi ve Codex araç politikası ayrı katmanlardır. Bir projeyi listede göstermek işletim sistemi düzeyinde yalnız o projeye okuma izni vermek değildir.

| Mod | Davranış |
|---|---|
| Observe | Katalog ve geçmiş; model görevi yürütülmez. |
| Read Only | Geniş okuma; yazma sandbox ile kısıtlanır. |
| Workspace Write | İzinli çalışma köklerine ve sistem geçici alanlarına yazma; yerel kapı ve proje tavanı gerekir. |
| Full Access | Geniş dosya/araç/ağ erişimi; yerel kapı ve uygun onay gerekir. Windows yönetici yetkisi sağlamaz. |

`executionEnabled: false` görev yürütmeyi kapatır. `enableWorkspaceWrite` ve `enableFullAccess` yerel kapılardır; örnekte kapalıdır. Modu `/permissions` menüsünden seçin. Aktif veya sonucu belirsiz görev varken mod değişikliği engellenebilir; önce görevin durumunu inceleyin.

## Tam erişim seçenekleri

Varsayılan süreli tam erişim, seçili bağlama bağlı tek kullanımlık onayla açılır; tek görev veya en fazla 120 saniye için verilir. `fullAccessSeconds` süreyi 1–120 saniye aralığında belirler. Süre dolması iptal isteği oluşturur; yapılmış etkileri geri almaz.

`personalFullAccess` ayrı, geniş yetkili bir kullanım seçeneğidir; görevler arasında tam erişimi koruyabilir. `persistPermissionsOnRestart` yeniden başlatma sonrası tercih kalıcılığını etkiler. Örnek yapılandırmada ikisi de kapalıdır. `desktopAutomation` da ayrıca açılması gereken bir kapıdır. Bu seçenekleri açmadan önce [güvenlik sınırlarını](SECURITY.md) okuyun.

## Onaylar ve sınırlar

Desteklenen komut/dosya onayları eşleşen kullanıcı, sohbet ve göreve bağlıdır. Değişmiş önizleme, bilinmeyen istek, süresi dolmuş onay ve genel oturum yetkilendirmesi reddedilir. Normal sandbox işlemlerinin her biri için onay penceresi beklemeyin. Yükseltilmiş bir komutun dosya ve ağ etkilerini ayrıca değerlendirin.

Read Only dar proje okuma izolasyonu değildir; kısıtlı modlarda tüm ağın kapalı olduğunu varsaymayın. Tam erişim aynı Windows hesabının sırlarına erişebilir. Görev iptali bağımsız alt süreçleri veya gerçekleşmiş değişiklikleri geri almayı garanti etmez.
