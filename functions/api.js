export async function onRequest(context) {
    const { request, env } = context;

    const corsHeaders = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
        "Cache-Control": "no-store",
        "Content-Type": "application/json;charset=utf-8"
    };

    if (request.method === "OPTIONS") {
        return new Response(null, { headers: corsHeaders });
    }

    const SUPABASE_URL = (env.SUPABASE_URL || "").trim().replace(/\/$/, "");
    const SUPABASE_ANON_KEY = (env.SUPABASE_ANON_KEY || env.SUPABASE_PUBLISHABLE_KEY || "").trim();
    const SUPABASE_SERVICE_ROLE_KEY = (env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
    const ADMIN_EMAILS = new Set(
        (env.SUPABASE_ADMIN_EMAILS || "").split(",").map(email => email.trim().toLowerCase()).filter(Boolean)
    );
    const SCANNER_EMAILS = new Set(
        (env.SUPABASE_SCANNER_EMAILS || "").split(",").map(email => email.trim().toLowerCase()).filter(Boolean)
    );
    const accessToken = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
    let isPublicScan = false;

    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
        return new Response(JSON.stringify({
            status: "error",
            message: "Environment Variable SUPABASE_URL atau SUPABASE_ANON_KEY belum terbaca di Cloudflare!"
        }), { status: 500, headers: corsHeaders });
    }

    // Helper REST API Supabase (Disesuaikan dengan Max Rows Supabase)
    async function sbFetch(endpoint, options = {}) {
        const url = `${SUPABASE_URL}/rest/v1/${endpoint}`;
        const apiKey = isPublicScan ? SUPABASE_SERVICE_ROLE_KEY : SUPABASE_ANON_KEY;
        const bearerToken = isPublicScan ? SUPABASE_SERVICE_ROLE_KEY : (accessToken || SUPABASE_ANON_KEY);
        if (isPublicScan && !SUPABASE_SERVICE_ROLE_KEY) {
            throw new Error("Environment Variable SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi untuk endpoint scan.");
        }
        const headers = {
            "apikey": apiKey,
            "Authorization": `Bearer ${bearerToken}`,
            "Content-Type": "application/json",
            "Range-Unit": "items",
            "Range": "0-19999",
            ...(options.headers || {})
        };
        const res = await fetch(url, { ...options, headers });
        if (!res.ok) {
            const errText = await res.text();
            const error = new Error(`Supabase Error (${res.status}): ${errText}`);
            error.status = res.status;
            throw error;
        }
        const text = await res.text();
        return text ? JSON.parse(text) : [];
    }

    async function authFetch(path, options = {}) {
        return fetch(`${SUPABASE_URL}/auth/v1/${path}`, {
            ...options,
            headers: {
                "apikey": SUPABASE_ANON_KEY,
                "Content-Type": "application/json",
                ...(options.headers || {})
            }
        });
    }

    async function verifyDatabaseAdmin(token) {
        const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/is_satui_admin`, {
            method: "POST",
            headers: {
                "apikey": SUPABASE_ANON_KEY,
                "Authorization": `Bearer ${token}`,
                "Content-Type": "application/json"
            },
            body: "{}"
        });
        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(`Pemeriksaan admin Supabase gagal (${response.status}): ${errorText}`);
        }
        return response.json();
    }

    function isAdminEmail(email) {
        return Boolean(email && ADMIN_EMAILS.has(String(email).trim().toLowerCase()));
    }

    function isScannerEmail(email) {
        return Boolean(email && SCANNER_EMAILS.has(String(email).trim().toLowerCase()));
    }

    function createSessionResponse(session) {
        return {
            access_token: session.access_token,
            refresh_token: session.refresh_token,
            expires_in: session.expires_in,
            expires_at: session.expires_at,
            token_type: session.token_type,
            user: { email: session.user && session.user.email }
        };
    }

    // Helper Waktu WITA (GMT+8)
    function getWitaNow() {
        const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Makassar" }));
        const dd = String(now.getDate()).padStart(2, "0");
        const mm = String(now.getMonth() + 1).padStart(2, "0");
        const yyyy = now.getFullYear();
        const hh = String(now.getHours()).padStart(2, "0");
        const min = String(now.getMinutes()).padStart(2, "0");
        const ss = String(now.getSeconds()).padStart(2, "0");
        return {
            dateObj: now,
            dayOfWeek: now.getDay(), // 0: Minggu, 1-4: Sen-Kam, 5: Jumat, 6: Sabtu
            totalMinutes: now.getHours() * 60 + now.getMinutes(),
            waktuFormatted: `${dd}/${mm}/${yyyy} ${hh}:${min}:${ss}`,
            tanggalISO: `${yyyy}-${mm}-${dd}`,
            tanggalPrefix: `${dd}/${mm}/${yyyy}`,
            jamMenit: `${hh}:${min}`
        };
    }

    // Helper Konversi Waktu Baris Log (Anti-Null untuk Data Scanner)
    function formatWaktuLog(row) {
        if (row.waktu && String(row.waktu).trim() !== "") {
            const w = String(row.waktu).trim();
            const isoMatch = w.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}:\d{2}:\d{2})/);
            if (isoMatch) {
                return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]} ${isoMatch[4]}`;
            }
            return w;
        }
        if (row.created_at) {
            const d = new Date(new Date(row.created_at).toLocaleString("en-US", { timeZone: "Asia/Makassar" }));
            if (!isNaN(d.getTime())) {
                const dd = String(d.getDate()).padStart(2, "0");
                const mm = String(d.getMonth() + 1).padStart(2, "0");
                const yyyy = d.getFullYear();
                const hh = String(d.getHours()).padStart(2, "0");
                const min = String(d.getMinutes()).padStart(2, "0");
                const ss = String(d.getSeconds()).padStart(2, "0");
                return `${dd}/${mm}/${yyyy} ${hh}:${min}:${ss}`;
            }
        }
        if (row.tanggal) {
            const parts = String(row.tanggal).split("-");
            if (parts.length === 3) {
                return `${parts[2]}/${parts[1]}/${parts[0]} 07:00:00`;
            }
            return String(row.tanggal);
        }
        return getWitaNow().waktuFormatted;
    }

    try {
        let body = {};
        if (request.method === "POST") {
            try {
                body = await request.json();
            } catch (e) {
                body = {};
            }
        }
        const aksi = body.aksi || body.action || (request.method === "GET" ? "check_version" : "get_data");

        if (aksi === "auth_login") {
            if (ADMIN_EMAILS.size === 0) {
                return new Response(JSON.stringify({
                    status: "error",
                    message: "SUPABASE_ADMIN_EMAILS belum dikonfigurasi di Cloudflare."
                }), { status: 503, headers: corsHeaders });
            }

            const email = String(body.email || "").trim().toLowerCase();
            const password = String(body.password || "");
            if (!email || !password) {
                return new Response(JSON.stringify({ status: "error", message: "Email dan password wajib diisi." }), {
                    status: 400, headers: corsHeaders
                });
            }

            const response = await authFetch("token?grant_type=password", {
                method: "POST",
                body: JSON.stringify({ email, password })
            });
            const session = await response.json();
            if (!response.ok) {
                return new Response(JSON.stringify({
                    status: "error",
                    message: "Login Supabase gagal. Periksa email dan password."
                }), { status: 401, headers: corsHeaders });
            }
            if (!isAdminEmail(session.user && session.user.email)) {
                await authFetch("logout", {
                    method: "POST",
                    headers: { "Authorization": `Bearer ${session.access_token}` }
                });
                return new Response(JSON.stringify({ status: "error", message: "Akun ini tidak memiliki akses administrator." }), {
                    status: 403, headers: corsHeaders
                });
            }
            if (!await verifyDatabaseAdmin(session.access_token)) {
                await authFetch("logout", {
                    method: "POST",
                    headers: { "Authorization": `Bearer ${session.access_token}` }
                });
                return new Response(JSON.stringify({
                    status: "error",
                    message: "Akun belum terdaftar sebagai administrator di Supabase."
                }), { status: 403, headers: corsHeaders });
            }

            return new Response(JSON.stringify({
                status: "success",
                session: createSessionResponse(session)
            }), { headers: corsHeaders });
        }

        if (aksi === "auth_refresh") {
            const refreshToken = String(body.refresh_token || "").trim();
            if (!refreshToken) {
                return new Response(JSON.stringify({ status: "error", message: "Sesi login telah berakhir." }), {
                    status: 401, headers: corsHeaders
                });
            }

            const response = await authFetch("token?grant_type=refresh_token", {
                method: "POST",
                body: JSON.stringify({ refresh_token: refreshToken })
            });
            const session = await response.json();
            if (!response.ok || !isAdminEmail(session.user && session.user.email)) {
                return new Response(JSON.stringify({ status: "error", message: "Sesi login tidak valid atau sudah berakhir." }), {
                    status: 401, headers: corsHeaders
                });
            }

            return new Response(JSON.stringify({
                status: "success",
                session: createSessionResponse(session)
            }), { headers: corsHeaders });
        }

        if (aksi === "auth_scanner_login") {
            if (SCANNER_EMAILS.size === 0) {
                return new Response(JSON.stringify({
                    status: "error",
                    message: "SUPABASE_SCANNER_EMAILS belum dikonfigurasi di Cloudflare."
                }), { status: 503, headers: corsHeaders });
            }

            const email = String(body.email || "").trim().toLowerCase();
            const password = String(body.password || "");
            if (!email || !password) {
                return new Response(JSON.stringify({ status: "error", message: "Email dan password scanner wajib diisi." }), {
                    status: 400, headers: corsHeaders
                });
            }

            const response = await authFetch("token?grant_type=password", {
                method: "POST",
                body: JSON.stringify({ email, password })
            });
            const session = await response.json();
            if (!response.ok) {
                return new Response(JSON.stringify({
                    status: "error",
                    message: "Login scanner gagal. Periksa email dan password."
                }), { status: 401, headers: corsHeaders });
            }
            if (!isScannerEmail(session.user && session.user.email)) {
                await authFetch("logout", {
                    method: "POST",
                    headers: { "Authorization": `Bearer ${session.access_token}` }
                });
                return new Response(JSON.stringify({ status: "error", message: "Akun ini tidak diizinkan untuk perangkat scanner." }), {
                    status: 403, headers: corsHeaders
                });
            }

            return new Response(JSON.stringify({
                status: "success",
                session: createSessionResponse(session)
            }), { headers: corsHeaders });
        }

        if (aksi === "auth_scanner_refresh") {
            const refreshToken = String(body.refresh_token || "").trim();
            if (!refreshToken) {
                return new Response(JSON.stringify({ status: "error", message: "Sesi scanner telah berakhir." }), {
                    status: 401, headers: corsHeaders
                });
            }

            const response = await authFetch("token?grant_type=refresh_token", {
                method: "POST",
                body: JSON.stringify({ refresh_token: refreshToken })
            });
            const session = await response.json();
            if (!response.ok || !isScannerEmail(session.user && session.user.email)) {
                return new Response(JSON.stringify({ status: "error", message: "Sesi scanner tidak valid atau sudah berakhir." }), {
                    status: 401, headers: corsHeaders
                });
            }

            return new Response(JSON.stringify({
                status: "success",
                session: createSessionResponse(session)
            }), { headers: corsHeaders });
        }

        if (aksi === "auth_logout") {
            if (accessToken) {
                await authFetch("logout", {
                    method: "POST",
                    headers: { "Authorization": `Bearer ${accessToken}` }
                });
            }
            return new Response(JSON.stringify({ status: "success" }), { headers: corsHeaders });
        }

        const isScanAction = ["scan", "absen", "catat_absen"].includes(aksi);
        const publicActions = new Set([
            "auth_login", "auth_refresh", "auth_logout",
            "auth_scanner_login", "auth_scanner_refresh", "check_version"
        ]);
        if (isScanAction) {
            if (!accessToken) {
                return new Response(JSON.stringify({ status: "error", message: "Sesi perangkat scanner diperlukan." }), {
                    status: 401, headers: corsHeaders
                });
            }

            const userResponse = await authFetch("user", {
                headers: { "Authorization": `Bearer ${accessToken}` }
            });
            if (!userResponse.ok) {
                return new Response(JSON.stringify({ status: "error", message: "Sesi perangkat scanner tidak valid." }), {
                    status: 401, headers: corsHeaders
                });
            }

            const scannerUser = await userResponse.json();
            if (!isScannerEmail(scannerUser.email)) {
                return new Response(JSON.stringify({ status: "error", message: "Akun ini tidak diizinkan untuk perangkat scanner." }), {
                    status: 403, headers: corsHeaders
                });
            }
            isPublicScan = true;
        } else if (!publicActions.has(aksi)) {
            if (!accessToken) {
                return new Response(JSON.stringify({ status: "error", message: "Sesi administrator diperlukan." }), {
                    status: 401, headers: corsHeaders
                });
            }
            if (ADMIN_EMAILS.size === 0) {
                return new Response(JSON.stringify({
                    status: "error",
                    message: "SUPABASE_ADMIN_EMAILS belum dikonfigurasi di Cloudflare."
                }), { status: 503, headers: corsHeaders });
            }

            const userResponse = await authFetch("user", {
                headers: { "Authorization": `Bearer ${accessToken}` }
            });
            if (!userResponse.ok) {
                return new Response(JSON.stringify({ status: "error", message: "Sesi administrator tidak valid." }), {
                    status: 401, headers: corsHeaders
                });
            }
            const user = await userResponse.json();
            if (!isAdminEmail(user.email)) {
                return new Response(JSON.stringify({ status: "error", message: "Akun ini tidak memiliki akses administrator." }), {
                    status: 403, headers: corsHeaders
                });
            }
            if (!await verifyDatabaseAdmin(accessToken)) {
                return new Response(JSON.stringify({ status: "error", message: "Akun belum terdaftar sebagai administrator di Supabase." }), {
                    status: 403, headers: corsHeaders
                });
            }
        }

        // 1. AMBIL SEMUA DATA (TERBARU TERLEBIH DAHULU)
        if (aksi === "get_data") {
            const [siswaData, guruData, absenDataDesc] = await Promise.all([
                sbFetch("siswa?select=nis,nama,kelas&order=kelas.asc,nama.asc"),
                sbFetch("guru?select=nip,nama,rfid&order=nama.asc"),
                sbFetch("log_absen?select=*&order=id.desc&limit=10000")
            ]);

            const absenData = (absenDataDesc || []).reverse();

            return new Response(JSON.stringify({
                status: "success",
                siswa: [["NIS", "Nama", "Kelas"], ...siswaData.map(s => [s.nis, s.nama, s.kelas])],
                guru: [["NIP", "Nama", "RFID"], ...guruData.map(g => [g.nip, g.nama, g.rfid || "-"])],
                absen: [["Waktu", "Nama", "NIS/NIP", "Kelas/Jabatan", "Status", "Tipe", "Pulang"], ...absenData.map(a => [
                    formatWaktuLog(a),
                    a.nama || "-",
                    a.nis_nip || a.nis || a.nip || "-",
                    a.kelas || a.kelas_jabatan || "-",
                    a.status || "Masuk",
                    a.tipe || (a.kelas === "Guru" ? "Guru" : "Siswa"),
                    a.pulang || ""
                ])]
            }), { headers: corsHeaders });
        }

        if (aksi === "get_student") {
            const nis = String(body.nis || "").trim();
            if (!nis) {
                return new Response(JSON.stringify({ status: "error", message: "NIS wajib diisi." }), {
                    status: 400, headers: corsHeaders
                });
            }

            const students = await sbFetch(
                `siswa?nis=eq.${encodeURIComponent(nis)}&select=nis,nama,kelas&limit=1`
            );
            return new Response(JSON.stringify({
                status: "success",
                student: students[0] || null
            }), { headers: corsHeaders });
        }

        if (aksi === "get_student_history") {
            const nis = String(body.nis || "").trim();
            if (!nis) {
                return new Response(JSON.stringify({ status: "error", message: "NIS wajib diisi." }), {
                    status: 400, headers: corsHeaders
                });
            }

            const records = await sbFetch(
                `log_absen?nis_nip=eq.${encodeURIComponent(nis)}&select=id,nis_nip,nama,kelas,status,tanggal,waktu,pulang&order=tanggal.desc,waktu.desc&limit=1000`
            );
            return new Response(JSON.stringify({
                status: "success",
                records
            }), { headers: corsHeaders });
        }

        // 2. IMPORT SISWA
        if (aksi === "import_siswa") {
            const list = (body.siswaList || []).map(s => ({
                nis: String(s.nis || "").trim(),
                nama: String(s.nama || "").trim().toUpperCase(),
                kelas: String(s.kelas || "").trim()
            })).filter(s => s.nis && s.nama);

            if (list.length > 0) {
                await sbFetch("siswa?on_conflict=nis", {
                    method: "POST",
                    headers: { "Prefer": "resolution=merge-duplicates" },
                    body: JSON.stringify(list)
                });
            }
            return new Response(JSON.stringify({ status: "success", message: `${list.length} siswa berhasil disimpan ke Supabase.` }), { headers: corsHeaders });
        }

        // 3. IMPORT GURU
        if (aksi === "import_guru") {
            const list = (body.guruList || []).map(g => ({
                nip: String(g.nip || "").trim(),
                nama: String(g.nama || "").trim(),
                rfid: String(g.rfid || "-").trim() || "-"
            })).filter(g => g.nip && g.nama);

            if (list.length > 0) {
                await sbFetch("guru?on_conflict=nip", {
                    method: "POST",
                    headers: { "Prefer": "resolution=merge-duplicates" },
                    body: JSON.stringify(list)
                });
            }
            return new Response(JSON.stringify({ status: "success", message: `${list.length} guru berhasil disimpan ke Supabase.` }), { headers: corsHeaders });
        }

        // 4. ABSEN MANUAL & SCAN QR/RFID (DENGAN LOGIKA TERLAMBAT & JAM PULANG)
        if (aksi === "absen_manual" || aksi === "scan" || aksi === "absen" || aksi === "catat_absen") {
            const wita = getWitaNow();
            const isManualAdmin = (aksi === "absen_manual");
            const nis = String(body.nis || body.nis_nip || body.id || "").trim();
            let nama = String(body.nama || "").trim();
            let reqStatus = String(body.status || body.mode || "").trim();

            const timestamp = String(body.timestamp || body.waktu || wita.waktuFormatted).trim();
            const tglPrefix = timestamp.split(" ")[0];
            const jamPart = (timestamp.split(" ")[1] || wita.jamMenit).substring(0, 5);
            const [dd, mm, yyyy] = tglPrefix.split("/");
            const tanggalISO = (yyyy && mm && dd) ? `${yyyy}-${mm}-${dd}` : wita.tanggalISO;

            const [jamH, jamM] = jamPart.split(":").map(n => parseInt(n, 10) || 0);
            const scanMinutes = jamH * 60 + jamM;
            const targetDateObj = (yyyy && mm && dd) ? new Date(parseInt(yyyy, 10), parseInt(mm, 10) - 1, parseInt(dd, 10)) : wita.dateObj;
            const dayOfWeek = targetDateObj.getDay(); // 0: Minggu, 1-4: Sen-Kam, 5: Jumat, 6: Sabtu

            // Aturan Batas Jam Masuk (07:25 WITA = 445 menit)
            const BATAS_MASUK_MENIT = 7 * 60 + 25;

            // Aturan Batas Jam Pulang: Senin-Kamis 14:30 (870), Jumat 11:00 (660), Sabtu 12:00 (720)
            let batasPulangMenit = 14 * 60 + 30;
            let labelJamPulang = "14:30";
            if (dayOfWeek === 5) {
                batasPulangMenit = 11 * 60;
                labelJamPulang = "11:00";
            } else if (dayOfWeek === 6) {
                batasPulangMenit = 12 * 60;
                labelJamPulang = "12:00";
            }

            let kelas = body.kelas || "-", tipe = body.tipe || "Siswa";
            const s = await sbFetch(`siswa?nis=eq.${encodeURIComponent(nis)}&select=nama,kelas`);
            if (s.length > 0) {
                kelas = s[0].kelas;
                if (!nama) nama = s[0].nama;
            } else {
                const g = await sbFetch(`guru?or=(nip.eq.${encodeURIComponent(nis)},rfid.eq.${encodeURIComponent(nis)})&select=nip,nama`);
                if (g.length > 0) {
                    kelas = "Guru";
                    tipe = "Guru";
                    if (!nama) nama = g[0].nama;
                }
            }

            const existing = await sbFetch(
                `log_absen?nis_nip=eq.${encodeURIComponent(nis)}&or=(waktu.like.${encodeURIComponent(tglPrefix)}*,tanggal.eq.${encodeURIComponent(tanggalISO)})&select=*&order=id.desc&limit=1`
            );

            // A. RESET PULANG DARI ADMIN
            if (reqStatus === "Reset_Pulang") {
                if (!isManualAdmin) {
                    return new Response(JSON.stringify({
                        status: "error",
                        message: "Reset status pulang hanya dapat dilakukan administrator."
                    }), { status: 403, headers: corsHeaders });
                }
                if (existing.length > 0) {
                    await sbFetch(`log_absen?id=eq.${existing[0].id}`, {
                        method: "PATCH",
                        body: JSON.stringify({ pulang: "" })
                    });
                }
                return new Response(JSON.stringify({ status: "success", message: `Status Pulang untuk ${nama} berhasil di-reset!` }), { headers: corsHeaders });
            }

            // B. IZIN ATAU SAKIT
            if (reqStatus === "Izin" || reqStatus === "Sakit") {
                if (!isManualAdmin) {
                    return new Response(JSON.stringify({
                        status: "error",
                        message: "Status izin dan sakit hanya dapat diatur administrator."
                    }), { status: 403, headers: corsHeaders });
                }
                if (existing.length > 0) {
                    await sbFetch(`log_absen?id=eq.${existing[0].id}`, {
                        method: "PATCH",
                        body: JSON.stringify({ waktu: timestamp, status: reqStatus })
                    });
                } else {
                    await sbFetch("log_absen", {
                        method: "POST",
                        body: JSON.stringify({
                            waktu: timestamp, tanggal: tanggalISO, nama, nis_nip: nis, kelas, status: reqStatus, tipe, pulang: ""
                        })
                    });
                }
                return new Response(JSON.stringify({ status: "success", message: `Presensi ${reqStatus} untuk ${nama} berhasil disimpan!` }), { headers: corsHeaders });
            }

            // C. PENENTUAN OTOMATIS MASUK vs PULANG & PROTEKSI JAM PULANG
            let isPulangAction = (reqStatus === "Pulang");
            if (!isManualAdmin && existing.length > 0 && (!reqStatus || reqStatus === "Masuk")) {
                isPulangAction = true;
            }

            if (isPulangAction) {
                if (!isManualAdmin && scanMinutes < batasPulangMenit) {
                    return new Response(JSON.stringify({
                        status: "warning",
                        message: `Halo ${nama}, Anda sudah tercatat hadir hari ini. Scan Pulang baru dibuka pukul ${labelJamPulang} WITA.`
                    }), { headers: corsHeaders });
                }

                if (existing.length > 0) {
                    await sbFetch(`log_absen?id=eq.${existing[0].id}`, {
                        method: "PATCH",
                        body: JSON.stringify({ pulang: `Pulang (${jamPart})` })
                    });
                } else {
                    await sbFetch("log_absen", {
                        method: "POST",
                        body: JSON.stringify({
                            waktu: timestamp, tanggal: tanggalISO, nama, nis_nip: nis, kelas, status: "Masuk", tipe, pulang: `Pulang (${jamPart})`
                        })
                    });
                }
                return new Response(JSON.stringify({ status: "success", message: `Status Pulang (${jamPart}) untuk ${nama} berhasil disimpan!` }), { headers: corsHeaders });
            }

            // D. PENCATATAN KEHADIRAN MASUK & DETEKSI TERLAMBAT (> 07:25 WITA)
            let finalStatusMasuk = "Masuk";
            if (scanMinutes > BATAS_MASUK_MENIT) {
                const selisihMenit = scanMinutes - BATAS_MASUK_MENIT;
                finalStatusMasuk = `Terlambat (+${selisihMenit} mnt)`;
            }

            if (existing.length > 0) {
                await sbFetch(`log_absen?id=eq.${existing[0].id}`, {
                    method: "PATCH",
                    body: JSON.stringify({ waktu: timestamp, status: finalStatusMasuk })
                });
            } else {
                await sbFetch("log_absen", {
                    method: "POST",
                    body: JSON.stringify({
                        waktu: timestamp, tanggal: tanggalISO, nama, nis_nip: nis, kelas, status: finalStatusMasuk, tipe, pulang: ""
                    })
                });
            }

            return new Response(JSON.stringify({ status: "success", message: `Presensi ${finalStatusMasuk} untuk ${nama} berhasil disimpan!` }), { headers: corsHeaders });
        }

        // 5. AKSI HAPUS DATA SISWA & GURU
        if (aksi === "hapus_siswa") {
            const nis = String(body.nis || "").trim();
            if (nis) await sbFetch(`siswa?nis=eq.${encodeURIComponent(nis)}`, { method: "DELETE" });
            return new Response(JSON.stringify({ status: "success" }), { headers: corsHeaders });
        }

        if (aksi === "hapus_kelas_siswa") {
            const kelas = String(body.kelas || "").trim();
            if (kelas) await sbFetch(`siswa?kelas=eq.${encodeURIComponent(kelas)}`, { method: "DELETE" });
            return new Response(JSON.stringify({ status: "success" }), { headers: corsHeaders });
        }

        if (aksi === "hapus_semua_siswa") {
            await sbFetch("siswa?nis=neq.___KOSONG___", { method: "DELETE" });
            return new Response(JSON.stringify({ status: "success" }), { headers: corsHeaders });
        }

        if (aksi === "hapus_guru") {
            const nip = String(body.nip || "").trim();
            if (nip) await sbFetch(`guru?nip=eq.${encodeURIComponent(nip)}`, { method: "DELETE" });
            return new Response(JSON.stringify({ status: "success" }), { headers: corsHeaders });
        }

        if (aksi === "hapus_semua_guru") {
            await sbFetch("guru?nip=neq.___KOSONG___", { method: "DELETE" });
            return new Response(JSON.stringify({ status: "success" }), { headers: corsHeaders });
        }

        // 6. RESTORE & HAPUS SEMUA DATABASE
        if (aksi === "hapus_semua_data") {
            await Promise.all([
                sbFetch("siswa?nis=neq.___KOSONG___", { method: "DELETE" }),
                sbFetch("guru?nip=neq.___KOSONG___", { method: "DELETE" }),
                sbFetch("log_absen?id=gt.0", { method: "DELETE" })
            ]);
            return new Response(JSON.stringify({ status: "success" }), { headers: corsHeaders });
        }

        if (aksi === "restore_all") {
            if (body.mode === "replace") {
                await Promise.all([
                    sbFetch("siswa?nis=neq.___KOSONG___", { method: "DELETE" }),
                    sbFetch("guru?nip=neq.___KOSONG___", { method: "DELETE" }),
                    sbFetch("log_absen?id=gt.0", { method: "DELETE" })
                ]);
            }
            const siswaRows = (body.siswa || []).slice(1).filter(r => r && r[0]).map(r => ({
                nis: String(r[0]).trim(), nama: String(r[1] || "").trim(), kelas: String(r[2] || "-").trim()
            }));
            const guruRows = (body.guru || []).slice(1).filter(r => r && r[0]).map(r => ({
                nip: String(r[0]).trim(), nama: String(r[1] || "").trim(), rfid: String(r[2] || "-").trim()
            }));
            const absenRows = (body.absen || []).slice(1).filter(r => r && r[0]).map(r => ({
                waktu: String(r[0]).trim(), nama: String(r[1] || "").trim(), nis_nip: String(r[2] || "").trim(),
                kelas: String(r[3] || "-").trim(), status: String(r[4] || "Masuk").trim(), tipe: String(r[5] || "Siswa").trim(), pulang: String(r[6] || "").trim()
            }));

            if (siswaRows.length > 0) {
                await sbFetch("siswa?on_conflict=nis", { method: "POST", headers: { "Prefer": "resolution=merge-duplicates" }, body: JSON.stringify(siswaRows) });
            }
            if (guruRows.length > 0) {
                await sbFetch("guru?on_conflict=nip", { method: "POST", headers: { "Prefer": "resolution=merge-duplicates" }, body: JSON.stringify(guruRows) });
            }
            if (absenRows.length > 0) {
                await sbFetch("log_absen", { method: "POST", body: JSON.stringify(absenRows) });
            }
            return new Response(JSON.stringify({ status: "success", message: "Restore ke Supabase selesai!" }), { headers: corsHeaders });
        }

        // 7. MANAJEMEN VERSI APK & AUTO-UPDATE ANDROID
        if (aksi === "get_upload_config") {
            return new Response(JSON.stringify({
                status: "success",
                supabaseUrl: SUPABASE_URL,
                supabaseKey: SUPABASE_ANON_KEY
            }), { headers: corsHeaders });
        }

        if (aksi === "check_version" || request.method === "GET") {
            const verData = await sbFetch("app_version?select=*&order=version_code.desc,id.desc&limit=10");
            const latest = verData.length > 0 ? verData[0] : {
                version_code: 1,
                version_name: "1.0.0",
                apk_url: "",
                changelog: "Versi awal rilis.",
                force_update: false,
                updated_at: new Date().toISOString()
            };
            const notesText = latest.changelog || latest.release_notes || "";
            return new Response(JSON.stringify({
                status: "success",
                version_code: Number(latest.version_code),
                version_name: latest.version_name,
                apk_url: latest.apk_url,
                release_notes: notesText,
                changelog: notesText,
                force_update: Boolean(latest.force_update),
                updated_at: latest.updated_at,
                history: verData
            }), { headers: corsHeaders });
        }

        if (aksi === "save_app_version") {
            const versionCode = Number(body.version_code);
            const versionName = String(body.version_name || "").trim();
            const apkUrl = String(body.apk_url || "").trim();
            const notesVal = String(body.release_notes ?? body.changelog ?? "").trim();

            if (!Number.isSafeInteger(versionCode) || versionCode < 1 || !versionName || !apkUrl) {
                return new Response(JSON.stringify({
                    status: "error",
                    message: "Version Code, Version Name, dan URL APK wajib valid."
                }), { status: 400, headers: corsHeaders });
            }

            await sbFetch("app_version", {
                method: "POST",
                body: JSON.stringify({
                    version_code: versionCode,
                    version_name: versionName,
                    apk_url: apkUrl,
                    changelog: notesVal,
                    force_update: Boolean(body.force_update)
                })
            });

            return new Response(JSON.stringify({
                status: "success",
                message: `Rilis APK v${versionName} berhasil dipublikasikan!`
            }), { headers: corsHeaders });
        }

        return new Response(JSON.stringify({ status: "error", message: `Aksi '${aksi}' tidak dikenali.` }), { headers: corsHeaders });

    } catch (err) {
        return new Response(JSON.stringify({ status: "error", message: err.message }), { status: 500, headers: corsHeaders });
    }
}
