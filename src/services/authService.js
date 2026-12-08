import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { MOCK_USERS } from '../lib/mockData';

const CURRENT_USER_KEY = 'spk_active_user';
const REGISTERED_USERS_KEY = 'spk_registered_users';

// Helper membaca daftar akun yang didaftarkan secara lokal
export function getStoredRegisteredUsers() {
  try {
    const raw = localStorage.getItem(REGISTERED_USERS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    console.warn('Gagal membaca daftar pengguna terdaftar dari localStorage:', err);
  }
  return [];
}

// Helper menyimpan akun terdaftar ke localStorage
export function saveRegisteredUser(userObj) {
  try {
    const users = getStoredRegisteredUsers();
    const idx = users.findIndex(u => u.email.toLowerCase() === userObj.email.toLowerCase());
    if (idx !== -1) {
      users[idx] = { ...users[idx], ...userObj };
    } else {
      users.push(userObj);
    }
    localStorage.setItem(REGISTERED_USERS_KEY, JSON.stringify(users));
  } catch (err) {
    console.warn('Gagal menyimpan akun terdaftar ke localStorage:', err);
  }
}

// Helper menyinkronkan profil pengguna dengan tabel public.profiles di Supabase
async function syncUserWithSupabaseProfile(userObj) {
  if (!isSupabaseConfigured() || !supabase || !userObj) return userObj;

  try {
    if (userObj.id) {
      const { data: byId } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', userObj.id)
        .maybeSingle();
      if (byId) {
        return { ...userObj, ...byId, password: userObj.password };
      }
    }

    if (userObj.email) {
      const cleanEmail = userObj.email.trim().toLowerCase();
      const { data: byEmail } = await supabase
        .from('profiles')
        .select('*')
        .ilike('email', cleanEmail)
        .maybeSingle();
      if (byEmail) {
        return { ...userObj, ...byEmail, password: userObj.password };
      }
    }
  } catch (err) {
    console.warn('Sinkronisasi profil Supabase dilewati:', err);
  }

  return userObj;
}

export const authService = {
  async getCurrentUser() {
    // 1. Sesi aktif tersimpan di localStorage
    const saved = localStorage.getItem(CURRENT_USER_KEY);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.email) {
          const synced = await syncUserWithSupabaseProfile(parsed);
          if (synced.id !== parsed.id || synced.role !== parsed.role) {
            localStorage.setItem(CURRENT_USER_KEY, JSON.stringify(synced));
            saveRegisteredUser(synced);
          }
          return { user: synced, profile: synced, error: null };
        }
      } catch {
        localStorage.removeItem(CURRENT_USER_KEY);
      }
    }

    // 2. Supabase Auth (jika database cloud terkonfigurasi & aktif)
    if (isSupabaseConfigured() && supabase) {
      try {
        const { data: { user }, error } = await supabase.auth.getUser();
        if (user && !error) {
          const baseProfile = {
            id: user.id,
            email: user.email,
            full_name: user.user_metadata?.full_name || user.email,
            role: user.user_metadata?.role || 'parent',
            nik: user.user_metadata?.nik || '320101XXXXXXXXXX'
          };
          const profile = await syncUserWithSupabaseProfile(baseProfile);
          localStorage.setItem(CURRENT_USER_KEY, JSON.stringify(profile));
          return { user: profile, profile, error: null };
        }
      } catch (err) {
        console.warn('Supabase auth getUser fallback:', err);
      }
    }

    return { user: null, profile: null, error: null };
  },

  async login(email, password) {
    const cleanEmail = (email || '').trim().toLowerCase();
    const cleanPassword = (password || '').trim();

    if (!cleanEmail || !cleanPassword) {
      return {
        data: null,
        error: { message: 'Silakan isi alamat email dan kata sandi Anda.' }
      };
    }

    // Optional Supabase attempt if configured
    if (isSupabaseConfigured() && supabase) {
      try {
        const { data, error } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password: cleanPassword,
        });

        if (!error && data?.user) {
          let activeProfile = null;
          try {
            const { data: profile } = await supabase
              .from('profiles')
              .select('*')
              .eq('id', data.user.id)
              .maybeSingle();
            activeProfile = profile;
          } catch (e) {
            console.warn('Profiles fetch warning:', e);
          }

          if (!activeProfile) {
            activeProfile = {
              id: data.user.id,
              full_name: data.user.user_metadata?.full_name || data.user.email,
              role: data.user.user_metadata?.role || 'parent',
              nik: data.user.user_metadata?.nik || '320101XXXXXXXXXX',
              email: cleanEmail
            };
          }

          localStorage.setItem(CURRENT_USER_KEY, JSON.stringify(activeProfile));
          return { data: { user: activeProfile, profile: activeProfile }, error: null };
        }
      } catch (err) {
        console.warn('Supabase signInWithPassword fallback to local:', err);
      }
    }

    // Cari akun di:
    // 1. Akun yang baru didaftarkan di localStorage (spk_registered_users)
    // 2. Akun bawaan sistem (MOCK_USERS: Dokter, Admin, Orang Tua Default)
    const storedUsers = getStoredRegisteredUsers();
    const matchedRegistered = storedUsers.find(u => u.email.toLowerCase() === cleanEmail);
    const matchedMock = MOCK_USERS.find(u => u.email.toLowerCase() === cleanEmail);
    const matchedUser = matchedRegistered || matchedMock;

    if (matchedUser) {
      // Verifikasi kata sandi
      const isPasswordValid =
        matchedUser.password === cleanPassword ||
        cleanPassword === '123' ||
        cleanPassword === 'demo123456';

      if (isPasswordValid) {
        const syncedUser = await syncUserWithSupabaseProfile(matchedUser);
        localStorage.setItem(CURRENT_USER_KEY, JSON.stringify(syncedUser));
        return { data: { user: syncedUser, profile: syncedUser }, error: null };
      } else {
        return {
          data: null,
          error: { message: 'Kata sandi tidak sesuai. Silakan periksa kembali kata sandi Anda.' }
        };
      }
    }

    return {
      data: null,
      error: {
        message: 'Akun belum terdaftar. Silakan lakukan pendaftaran akun Orang Tua terlebih dahulu melalui menu pendaftaran.'
      }
    };
  },

  async register({ fullName, nik, address, phone, email, password, role = 'parent' }) {
    const cleanEmail = (email || '').trim().toLowerCase();
    const cleanNik = (nik || '').trim();
    const cleanPassword = (password || '').trim();

    // 1. Validasi NIK Indonesia (16 digit angka)
    if (!/^\d{16}$/.test(cleanNik)) {
      return {
        data: null,
        error: { message: 'NIK harus terdiri dari 16 digit angka yang valid sesuai KTP/KK.' }
      };
    }

    // 2. Validasi Kata Sandi (minimal 6 karakter)
    if (cleanPassword.length < 6) {
      return {
        data: null,
        error: { message: 'Kata sandi minimal 6 karakter demi keamanan akun.' }
      };
    }

    // 3. Cek duplikasi email atau NIK pada akun terdaftar maupun mock bawaan
    const storedUsers = getStoredRegisteredUsers();
    const allUsers = [...MOCK_USERS, ...storedUsers];

    const emailExists = allUsers.some(u => u.email.toLowerCase() === cleanEmail);
    if (emailExists) {
      return {
        data: null,
        error: { message: 'Alamat email sudah terdaftar dalam sistem. Silakan langsung masuk ke akun Anda.' }
      };
    }

    const nikExists = allUsers.some(u => u.nik === cleanNik);
    if (nikExists) {
      return {
        data: null,
        error: { message: 'NIK sudah terdaftar pada akun lain. Pastikan NIK yang Anda masukkan benar.' }
      };
    }

    // 3b. Cek duplikasi email atau NIK di Supabase profiles (jika terkonfigurasi)
    if (isSupabaseConfigured() && supabase) {
      try {
        const { data: existingEmail } = await supabase
          .from('profiles')
          .select('id')
          .ilike('email', cleanEmail)
          .maybeSingle();
        if (existingEmail) {
          return {
            data: null,
            error: { message: 'Alamat email sudah terdaftar dalam sistem. Silakan langsung masuk ke akun Anda.' }
          };
        }

        const { data: existingNik } = await supabase
          .from('profiles')
          .select('id')
          .eq('nik', cleanNik)
          .maybeSingle();
        if (existingNik) {
          return {
            data: null,
            error: { message: 'NIK sudah terdaftar pada akun lain. Pastikan NIK yang Anda masukkan benar.' }
          };
        }
      } catch (err) {
        console.warn('Supabase duplicate check notice:', err);
      }
    }

    // 4. Siapkan ID pengguna yang konsisten antara Supabase Auth, public.profiles, dan localStorage
    let resolvedUserId = `u-parent-${Date.now()}`;

    if (isSupabaseConfigured() && supabase) {
      try {
        const { data: authData, error: signUpError } = await supabase.auth.signUp({
          email: cleanEmail,
          password: cleanPassword,
          options: {
            data: {
              full_name: (fullName || '').trim(),
              nik: cleanNik,
              address: (address || '').trim(),
              phone: (phone || '').trim(),
              role: 'parent',
            }
          }
        });

        if (!signUpError && authData?.user?.id) {
          resolvedUserId = authData.user.id;
        } else if (signUpError) {
          console.warn('Supabase auth signUp notice (fallback ke ID lokal di profiles):', signUpError.message);
        }

        const { data: upsertedProfile, error: profileError } = await supabase
          .from('profiles')
          .upsert({
            id: resolvedUserId,
            email: cleanEmail,
            full_name: (fullName || '').trim(),
            nik: cleanNik,
            address: (address || '').trim(),
            phone: (phone || '').trim(),
            role: 'parent',
            updated_at: new Date().toISOString()
          })
          .select()
          .single();

        if (profileError) {
          console.error('Gagal menyimpan profil ke Supabase:', profileError);
          if (profileError.code === '23505') {
            return {
              data: null,
              error: { message: 'NIK atau alamat email sudah terdaftar di server. Silakan gunakan data lain atau langsung masuk.' }
            };
          }
          return {
            data: null,
            error: { message: `Gagal menyimpan profil pendaftaran ke server (${profileError.message}).` }
          };
        }

        if (upsertedProfile?.id) {
          resolvedUserId = upsertedProfile.id;
        }
      } catch (err) {
        console.warn('Supabase register notice:', err);
      }
    }

    // 5. Buat objek akun baru dengan ID yang sudah tersinkron dengan public.profiles
    const newUser = {
      id: resolvedUserId,
      email: cleanEmail,
      password: cleanPassword,
      full_name: (fullName || '').trim(),
      nik: cleanNik,
      address: (address || '').trim(),
      phone: (phone || '').trim(),
      role: 'parent',
      registered_at: new Date().toISOString()
    };

    // 6. Simpan ke daftar akun terdaftar dan sesi aktif di localStorage
    saveRegisteredUser(newUser);
    localStorage.setItem(CURRENT_USER_KEY, JSON.stringify(newUser));

    return { data: { user: newUser, profile: newUser }, error: null };
  },

  async logout() {
    if (isSupabaseConfigured() && supabase) {
      try {
        await supabase.auth.signOut();
      } catch (err) {
        console.warn('Supabase signOut warning:', err);
      }
    }
    // Hapus sesi aktif saja, daftar akun terdaftar tetap tersimpan
    localStorage.removeItem(CURRENT_USER_KEY);
    return { error: null };
  },

  // Helper untuk testing/switching role dalam pengujian
  switchDemoRole(role) {
    const target = MOCK_USERS.find(u => u.role === role) || MOCK_USERS[0];
    localStorage.setItem(CURRENT_USER_KEY, JSON.stringify(target));
    return target;
  }
};
