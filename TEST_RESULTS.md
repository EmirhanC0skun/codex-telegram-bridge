# Test kapsamı

```powershell
npm ci
npm run check
```

`check` sırasıyla TypeScript tür kontrolünü, derlemeyi ve Node testlerini çalıştırır. Testler izin/yetkilendirme, durum kurtarma, dosya aktarımı, mesaj filtreleme, sahte App Server protokolü, supervisor ve Windows kurulum davranışlarını kapsar. Windows testleri izole geçici dizinlerde ACL, DPAPI ve paketleme kontrolleri yapar.

Gerçek Telegram botu, gerçek Codex model görevi ve kurulu canlı Bridge bu yayın kontrolünün parçası değildir. Otomatik test başarısı bunların canlı kabulü anlamına gelmez. Kişisel test raporları ve kurulum kayıtları yayın paketine dahil edilmemiştir.

Sürüm 0.5.4 yayın kontrolü (Windows 11, Node.js 24): tür kontrolü ve derleme başarılı, 266 testin 266'sı geçti, atlanan test yok.
