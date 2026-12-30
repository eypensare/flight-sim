---
description: FPV-Drone AI Agent kuralları — Git/PR sınırları, zorunlu mikro-commit politikası, korunan dosyalar, doğrulama kapısı ve kapsam disiplini.
---

# FPV-Drone AI Agent Kuralları (`AGENTS.md`)

> Bu dosya Antigravity ve diğer AI kodlama/otomasyon araçları (Orchestrator vb.) tarafından her oturumda otomatik olarak yüklenen çalışma alanı kural dosyasıdır. Kaynak dosya: `RULES.md`.

Bu dosyadaki kurallar tüm AI kodlama/otomasyon oturumları (Antigravity, Orchestrator vb.) için **kesin ve istisnasız** geçerlidir.

## 1. Git & GitHub Otomasyon Sınırları (Altın Oran)
- **İzin Verilenler:**
  - Yalnızca aktif özellik dalında (`feat/*`, `fix/*`, `refactor/*`) çalış.
  - Özellik dalını (`origin/feat/...`) uzaktaki depoya **push** et.
  - Görev tamamlanıp doğrulamalar geçtiğinde GitHub'da **`main` dalına hedefleyen bir Pull Request (PR)** aç; PR açıklamasına yapılan değişikliklerin özetini ve test/doğrulama sonucunu ekle.
- **Kesinlikle Yasak Olanlar:**
  - **`main` dalına doğrudan commit veya push ATMA.**
  - **Kullanıcı ilgili sohbette açıkça onay vermeden PR'ları kendi başına `main` dalına MERGE ETME.**
  - `git push --force`, `git reset --hard` veya geçmişi silen yıkıcı Git komutlarını **kullanma**.

## 2. Zorunlu Mikro-Commit Politikası
- **Her dosya değişikliğinde anında ayrı commit:** Herhangi bir dosyada düzenleme (`edit_file`) yapar yapmaz, başka bir dosyaya geçmeden **anında tek dosya bazlı ayrı bir commit** at (`git add <dosya_yolu> && git commit -m "..."`).
- **Aynı dosyada tekrar düzenleme:** Aynı oturumda aynı dosyaya 2. kez düzenleme yapılırsa, bu değişiklik için de **2. ayrı bir commit** at.
- **Toplu commit YASAĞI:** `git add .` veya `git add -A` ile birden fazla dosyayı tek bir commit'te birleştirmek **kesinlikle yasaktır**.
- **Commit mesajı formatı:** Kısa, açıklayıcı ve neyin değiştiğini özetleyen mesajlar kullan (`feat(replay): ...`, `fix(hud): ...`, `style(dock): ...`, `refactor(engine): ...`).

## 3. Korunan Dosyalar (DOKUNMA)
Kullanıcı ilgili promptta açıkça isim vererek izin vermedikçe aşağıdaki dosyalara **hiçbir şekilde dokunma**:
- `FixedWingPhysics.ts`
- `DroneController.ts`
- `PhysicsWorld.ts`
- `DroneModelLoader.ts`
- `vite.config.ts`
- `.env` ve tüm gizli anahtar / kimlik bilgisi dosyaları

## 4. Doğrulama & Kalite Kapısı
PR açmadan veya görevi "tamamlandı" olarak işaretlemeden önce aşağıdaki kontrollerin **0 hata** ile geçtiğini doğrula:
1. `npm run typecheck`
2. `npm run build`

Eğer bir hata çıkarsa PR açmadan önce kendi dalında düzelt (yine mikro-commit kuralıyla) ve yeniden doğrula.

## 5. Kapsam Disiplini
- Yalnızca istenen görev kapsamındaki dosyaları düzenle; alakasız dosyalarda "temizlik" veya yeniden biçimlendirme (refactor) yapma.
- Mevcut işlevselliği (ör. replay `IN/OUT` kırpma, ses muxing, `F1` HUD kontrolü, `C` kamera değiştirme, `P/ESC` çıkış) koru.
