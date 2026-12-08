import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { MOCK_CHILDREN, MOCK_POSYANDU, MOCK_EXAMINATIONS } from '../lib/mockData';
import { getChildAgeGroup } from '../lib/spk/ageGroups';

const CHILDREN_STORAGE_KEY = 'spk_children_store';
const MOCK_DATA_VERSION = 'v2026.11.23-clean14balita';

function loadStoredChildren() {
  try {
    const storedVersion = localStorage.getItem('spk_mock_version_children');
    if (storedVersion !== MOCK_DATA_VERSION) {
      localStorage.setItem('spk_mock_version_children', MOCK_DATA_VERSION);
      localStorage.setItem(CHILDREN_STORAGE_KEY, JSON.stringify(MOCK_CHILDREN));
      return [...MOCK_CHILDREN];
    }

    const raw = localStorage.getItem(CHILDREN_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch (err) {
    console.warn('Gagal membaca data anak dari localStorage:', err);
  }
  return [...MOCK_CHILDREN];
}

function saveStoredChildren(children) {
  childrenStore = children;
  try {
    localStorage.setItem(CHILDREN_STORAGE_KEY, JSON.stringify(children));
  } catch (err) {
    console.warn('Gagal menyimpan data anak ke localStorage:', err);
  }
}

let childrenStore = loadStoredChildren();

export const childService = {
  async getChildrenByParent(parentId) {
    if (isSupabaseConfigured()) {
      try {
        let resolvedParentId = parentId;

        // Jika parentId lokal belum cocok dengan profil Supabase, cocokkan via email sesi aktif
        try {
          const { data: existingProfile } = await supabase
            .from('profiles')
            .select('id')
            .eq('id', resolvedParentId)
            .maybeSingle();

          if (!existingProfile) {
            const rawUser = localStorage.getItem('spk_active_user');
            const activeUser = rawUser ? JSON.parse(rawUser) : null;
            if (activeUser?.email) {
              const { data: byEmail } = await supabase
                .from('profiles')
                .select('id')
                .ilike('email', activeUser.email.trim().toLowerCase())
                .maybeSingle();
              if (byEmail?.id) {
                resolvedParentId = byEmail.id;
              }
            }
          }
        } catch (syncErr) {
          console.warn('Sinkronisasi parentId di getChildrenByParent:', syncErr);
        }

        const { data, error } = await supabase
          .from('children')
          .select('*, posyandu:posyandu_id(name)')
          .eq('parent_id', resolvedParentId)
          .order('created_at', { ascending: false });

        if (!error && Array.isArray(data)) {
          return {
            data: data.map(c => ({
              ...c,
              posyandu_name: c.posyandu?.name || 'Belum Ditetapkan'
            })),
            error: null
          };
        }
      } catch (err) {
        console.warn('Supabase getChildrenByParent warning:', err);
      }
    }

    const data = childrenStore.filter(c => c.parent_id === parentId);
    return { data, error: null };
  },

  async getAllChildren() {
    if (isSupabaseConfigured()) {
      try {
        const { data, error } = await supabase
          .from('children')
          .select('*, posyandu:posyandu_id(name), parent:parent_id(full_name, phone)')
          .order('created_at', { ascending: false });

        if (!error && data && data.length > 0) {
          return {
            data: data.map(c => ({
              ...c,
              posyandu_name: c.posyandu?.name || 'Belum Ditetapkan',
              parent_name: c.parent?.full_name || 'Orang Tua'
            })),
            error: null
          };
        }
      } catch (err) {
        console.warn('Supabase getAllChildren warning:', err);
      }
    }

    return { data: [...childrenStore], error: null };
  },

  async getChildById(id) {
    if (isSupabaseConfigured()) {
      try {
        const { data, error } = await supabase
          .from('children')
          .select('*, posyandu:posyandu_id(name, address), parent:parent_id(full_name, phone, nik)')
          .eq('id', id)
          .single();

        if (!error && data) {
          return {
            data: {
              ...data,
              posyandu_name: data.posyandu?.name || 'Belum Ditetapkan',
              parent_name: data.parent?.full_name || 'Orang Tua'
            },
            error: null
          };
        }
      } catch (err) {
        console.warn('Supabase getChildById warning:', err);
      }
    }

    const found = childrenStore.find(c => c.id === id);
    if (!found) return { data: null, error: { message: 'Data anak tidak ditemukan.' } };
    return { data: found, error: null };
  },

  async registerChild({ parentId, parentName, parentEmail, posyanduId, name, dateOfBirth, sex, birthWeight, birthHeight }) {
    // 1. Validasi tanggal lahir tidak boleh di masa depan
    const dob = new Date(dateOfBirth);
    const today = new Date();
    if (dob > today) {
      return { data: null, error: { message: 'Tanggal lahir tidak boleh berada di masa depan.' } };
    }

    // 2. Periksa usia balita (maksimal 60 bulan / 5 tahun)
    const diffMonths = (today.getFullYear() - dob.getFullYear()) * 12 + (today.getMonth() - dob.getMonth());
    if (diffMonths > 60) {
      return {
        data: null,
        error: { message: 'Anak telah berusia lebih dari 5 tahun (60 bulan) dan melewati kategori balita aktif Posyandu.' }
      };
    }

    if (isSupabaseConfigured()) {
      try {
        // Pastikan profil orang tua benar-benar ada di public.profiles agar FK children_parent_id_fkey selalu valid
        let activeUser = null;
        try {
          const rawUser = localStorage.getItem('spk_active_user');
          activeUser = rawUser ? JSON.parse(rawUser) : null;
        } catch {
          activeUser = null;
        }

        let resolvedParentId = parentId || activeUser?.id;
        const resolvedEmail = (parentEmail || activeUser?.email || '').trim().toLowerCase();

        const { data: existingById } = resolvedParentId
          ? await supabase.from('profiles').select('id').eq('id', resolvedParentId).maybeSingle()
          : { data: null };

        if (!existingById) {
          let matchedByEmail = null;
          if (resolvedEmail) {
            const { data: byEmail } = await supabase
              .from('profiles')
              .select('id')
              .ilike('email', resolvedEmail)
              .maybeSingle();
            matchedByEmail = byEmail;
          }

          if (matchedByEmail?.id) {
            resolvedParentId = matchedByEmail.id;
            if (activeUser) {
              localStorage.setItem('spk_active_user', JSON.stringify({ ...activeUser, id: resolvedParentId }));
            }
          } else {
            // Buat profil di public.profiles jika akun orang tua sebelumnya hanya tersimpan lokal
            resolvedParentId = resolvedParentId || `u-parent-${Date.now()}`;
            const fallbackNik = activeUser?.nik || `99${String(Date.now()).slice(-14)}`;
            const { error: upsertErr } = await supabase.from('profiles').upsert({
              id: resolvedParentId,
              email: resolvedEmail || null,
              full_name: (parentName || activeUser?.full_name || 'Orang Tua').trim(),
              nik: fallbackNik,
              address: activeUser?.address || '-',
              phone: activeUser?.phone || null,
              role: activeUser?.role || 'parent',
              updated_at: new Date().toISOString()
            });
            if (upsertErr) {
              console.error('Gagal menyinkronkan profil orang tua ke Supabase:', upsertErr);
              return {
                data: null,
                error: { message: `Gagal menyinkronkan profil orang tua ke database (${upsertErr.message}).` }
              };
            }
          }
        }

        const { data, error } = await supabase
          .from('children')
          .insert({
            parent_id: resolvedParentId,
            posyandu_id: posyanduId || null,
            name: (name || '').trim(),
            date_of_birth: dateOfBirth,
            sex,
            birth_weight_kg: birthWeight ? Number(birthWeight) : null,
            birth_height_cm: birthHeight ? Number(birthHeight) : null,
            registration_status: 'pending_registration',
          })
          .select('*, posyandu:posyandu_id(name), parent:parent_id(full_name, phone)')
          .single();

        if (!error && data) {
          const enriched = {
            ...data,
            posyandu_name: data.posyandu?.name || 'Belum Ditetapkan',
            parent_name: data.parent?.full_name || parentName || 'Orang Tua'
          };
          childrenStore = [enriched, ...childrenStore.filter(c => c.id !== enriched.id)];
          saveStoredChildren(childrenStore);
          return { data: enriched, error: null };
        }

        if (error) {
          console.error('Supabase registerChild error:', error);
          return {
            data: null,
            error: { message: `Gagal menyimpan pendaftaran anak ke server: ${error.message}` }
          };
        }
      } catch (err) {
        console.error('Supabase registerChild exception:', err);
        return {
          data: null,
          error: { message: 'Terjadi gangguan koneksi saat menyimpan pendaftaran anak ke server.' }
        };
      }
    }

    // Local Store Mode
    const posyanduObj = MOCK_POSYANDU.find(p => p.id === posyanduId) || MOCK_POSYANDU[0];
    const newChild = {
      id: `child-${Date.now()}`,
      parent_id: parentId,
      parent_name: parentName || 'Orang Tua',
      posyandu_id: posyanduObj?.id || 'posyandu-1',
      posyandu_name: posyanduObj?.name || 'Posyandu Mawar Indah',
      name,
      date_of_birth: dateOfBirth,
      sex,
      birth_weight_kg: birthWeight ? Number(birthWeight) : null,
      birth_height_cm: birthHeight ? Number(birthHeight) : null,
      registration_status: 'pending_registration',
      created_at: new Date().toISOString()
    };

    childrenStore.unshift(newChild);
    saveStoredChildren(childrenStore);

    // Otomatis buat pemeriksaan baseline terverifikasi dari data pendaftaran awal
    // agar balita langsung memiliki data perhitungan SPK dan kurva grafik
    try {
      const birthYear = new Date(dateOfBirth).getFullYear();
      const currentYear = new Date().getFullYear();
      const currentMonth = String(new Date().getMonth() + 1).padStart(2, '0');
      const initialPeriodCode = `${currentYear}-${currentMonth}`;
      const ageInfo = getChildAgeGroup(dateOfBirth, initialPeriodCode);

      const initialExam = {
        id: `exam-init-${newChild.id}`,
        child_id: newChild.id,
        child_name: newChild.name,
        birth_year: birthYear,
        age_in_months: ageInfo.ageInMonths,
        age_group_id: ageInfo.groupId,
        age_group_name: ageInfo.groupName,
        posyandu_id: posyanduObj?.id || 'posyandu-1',
        posyandu_name: posyanduObj?.name || 'Posyandu Mawar Indah',
        examined_at: new Date().toISOString(),
        period_code: initialPeriodCode,
        status: 'verified',
        recorded_by: parentId || 'u-parent',
        recorded_by_name: parentName || 'Pendaftaran Mandiri Orang Tua',
        verified_by: 'u-staff-1',
        verified_by_name: 'dr. Dewi Anggraini, Sp.A',
        verified_at: new Date().toISOString(),
        notes: `Data antropometri pendaftaran awal: BB ${birthWeight || '-'} kg, TB ${birthHeight || '-'} cm.`,
        values: {
          C1: birthWeight ? Number(birthWeight) : 3.2,
          C2: birthHeight ? Number(birthHeight) : 50.0,
          C3: 35.0,
          C5: 100,
          K1: 4,
          K2: 4,
          K3: 4,
          K4: 4,
          K5: 4,
          raw_bb: birthWeight ? Number(birthWeight) : 3.2,
          raw_tb: birthHeight ? Number(birthHeight) : 50.0,
          raw_lk: 35.0,
          raw_imun: 100,
          raw_gizi: 4
        },
        saw_score: null,
        saw_rank: null
      };

      const rawE = localStorage.getItem('spk_examinations_store');
      let currentExams = rawE ? JSON.parse(rawE) : [...MOCK_EXAMINATIONS];
      if (!Array.isArray(currentExams)) currentExams = [...MOCK_EXAMINATIONS];
      // Cek agar tidak duplikat
      const exists = currentExams.some(e => e.child_id === newChild.id && e.period_code === initialPeriodCode);
      if (!exists) {
        currentExams.unshift(initialExam);
        localStorage.setItem('spk_examinations_store', JSON.stringify(currentExams));
      }
    } catch (e) {
      console.warn('Gagal menambahkan initial exam:', e);
    }

    return { data: newChild, error: null };
  },

  async updateRegistrationStatus(childId, status) {
    if (isSupabaseConfigured()) {
      try {
        const { data, error } = await supabase
          .from('children')
          .update({ registration_status: status, updated_at: new Date().toISOString() })
          .eq('id', childId)
          .select()
          .single();

        if (!error && data) {
          const idx = childrenStore.findIndex(c => c.id === childId);
          if (idx !== -1) {
            childrenStore[idx] = { ...childrenStore[idx], ...data };
          } else {
            childrenStore.unshift(data);
          }
          saveStoredChildren(childrenStore);
          return { data, error: null };
        }
      } catch (err) {
        console.warn('Supabase updateRegistrationStatus warning:', err);
      }
    }

    const idx = childrenStore.findIndex(c => c.id === childId);
    if (idx !== -1) {
      childrenStore[idx].registration_status = status;
      saveStoredChildren(childrenStore);
      return { data: childrenStore[idx], error: null };
    }
    return { data: null, error: { message: 'Anak tidak ditemukan' } };
  }
};
