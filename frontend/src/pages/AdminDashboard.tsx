import { useEffect, useState, useMemo, useRef } from "react";
import axios from "axios";
import {
  LayoutDashboard,
  Users,
  Calendar,
  Clock,
  CheckCircle,
  QrCode,
  LogOut,
  Copy,
  Check,
  BookOpen,
  GraduationCap,
  CalendarDays,
  Briefcase,
  FileOutput,
  Sun,
  Moon,
  MapPin,
  Menu,
  X,
  Filter,
  FileSpreadsheet,
  FileText,
  Loader2,
  ChevronDown,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useAuth } from "../hooks/useAuth";
import { useAuthStore } from "../stores";
import { useTheme } from "../contexts/ThemeContext";
import { MapPicker } from "../components/MapPicker";
import { LogoutConfirmModal } from "../components/LogoutConfirmModal";
import { ToastContainer, useToast } from "../components/Toast";
import { Modal } from "../components/Modal";
import api from "../lib/api";
import {
  buildHistoryQuery,
  changeHistoryJurusan,
  createHistoryFilters,
  getHistoryMonthDays,
  normalizeHistoryCalendar,
} from "../lib/attendanceHistory";
import type {
  AttendanceHistoryFilters,
  AttendanceSessionsResponse,
  HistoryExportFormat,
  HistoryFilterType,
} from "../lib/attendanceHistory";

const historySelectClass = "min-h-[44px] w-full min-w-0 px-3 py-2 text-sm rounded-lg border border-gray-500 dark:border-gray-400 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 dark:focus-visible:outline-emerald-400";
const historyExportClass = "min-h-[44px] flex items-center justify-center gap-2 px-4 py-2 bg-emerald-700 text-white rounded-lg text-sm font-medium hover:bg-emerald-800 active:bg-emerald-900 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 dark:focus-visible:outline-emerald-400 disabled:opacity-50 disabled:cursor-not-allowed";

async function historyErrorMessage(cause: unknown, fallback: string): Promise<string> {
  if (axios.isAxiosError(cause)) {
    let data: unknown = cause.response?.data;
    if (data instanceof Blob) {
      try {
        data = JSON.parse(await data.text());
      } catch {
        return fallback;
      }
    }
    if (data && typeof data === "object" && "detail" in data && typeof data.detail === "string") {
      return `${fallback} ${data.detail}`;
    }
  }
  return fallback;
}

// Jurusan dihapus — belum ada endpoint backend, tab dinonaktifkan sementara

  const tabs: { id: Tab; label: string; Icon: typeof LayoutDashboard }[] = [
    { id: "dashboard", label: "Dashboard", Icon: LayoutDashboard },
    { id: "guru", label: "Guru", Icon: Users },
    { id: "qr", label: "QR Ruangan", Icon: QrCode },
    { id: "izin", label: "Izin", Icon: CheckCircle },
    { id: "jadwal", label: "Jadwal Kelas", Icon: CalendarDays },
    { id: "laporan", label: "History Absensi", Icon: FileOutput },
    { id: "jurusan", label: "Jurusan", Icon: Briefcase },
    { id: "kelas", label: "Kelas", Icon: GraduationCap },
    { id: "mapel", label: "Mata Pelajaran", Icon: BookOpen },
  ];

interface Teacher {
  id: string;
  name: string;
  email: string;
  nip: string;
  phone?: string;
}

interface Room {
  id: string;
  name: string;
  room_code: string;
  geofence_radius?: number;
  geolocation?: string;
}

interface Leave {
  id: string;
  teacher_id: string;
  teacher_name?: string;
  teacher_nip?: string;
  teacher_email?: string;
  start_date: string;
  end_date: string;
  reason: string;
  status: string;
}

interface Subject {
  id: string;
  name: string;
  code: string;
  description?: string;
  school_id?: string;
  jurusan_id?: string;
}

interface Grade {
  id: string;
  name: string;
  grade_level: number;
  school_id: string;
  jurusan_id?: string;
  jurusan_name?: string;
}

interface Jurusan {
  id: string;
  name: string;
  code: string;
  description?: string;
}

interface GradeSchedule {
  id: string;
  grade_id: string;
  subject_id: string;
  teacher_id: string;
  day_of_week: string;
  start_time: string;
  end_time: string;
  room_id?: string;
  grade_name?: string;
  subject_name?: string;
  teacher_name?: string;
  jurusan_name?: string;
  room_name?: string;
  room_code?: string;
}

type Tab = "dashboard" | "guru" | "qr" | "izin" | "jurusan" | "mapel" | "kelas" | "jadwal" | "laporan";

interface ResetPasswordModal {
  open: boolean;
  teacherId: string;
  teacherName: string;
  teacherEmail: string;
}

const AdminDashboard = () => {
  const { user } = useAuth();
  const [currentTime, setCurrentTime] = useState(new Date());

  // Realtime clock update
  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const [tab, setTab] = useState<Tab>(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("sipguru-active-tab");
      if (saved && ["dashboard", "guru", "qr", "izin", "jurusan", "mapel", "kelas", "jadwal", "laporan"].includes(saved)) {
        return saved as Tab;
      }
    }
    return "dashboard";
  });
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [leaves, setLeaves] = useState<Leave[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [grades, setGrades] = useState<Grade[]>([]);
  const [jurusanList, setJurusanList] = useState<Jurusan[]>([]);
  const [gradeSchedules, setGradeSchedules] = useState<GradeSchedule[]>([]);
  const [stats, setStats] = useState({ total: 0, on_time: 0, late: 0 });
  const [qrToken, setQrToken] = useState("");
  const [qrRoom, setQrRoom] = useState("");
  const [copied, setCopied] = useState(false);
  const [generatingId, setGeneratingId] = useState<string | null>(null);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrPanel, setQrPanel] = useState<"qr" | "rooms">("qr");
  const [qrFilters, setQrFilters] = useState({ search: "", jurusanId: "", gradeId: "", dayOfWeek: "" });
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState("");

  // Mobile sidebar/drawer state
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  // Form states
  const [newSubject, setNewSubject] = useState({ name: "", code: "", description: "", jurusan_id: "" });
  const [newGrade, setNewGrade] = useState({ name: "", grade_level: 1, jurusan_id: "" });
  const [newJurusan, setNewJurusan] = useState({ name: "", code: "", description: "" });
  const [newSchedule, setNewSchedule] = useState({
    grade_id: "",
    subject_id: "",
    teacher_id: "",
    day_of_week: "Senin",
    start_time: "07:00",
    end_time: "12:00",
    room_id: "",
  });

  // Modal states
  const [showAddGradeModal, setShowAddGradeModal] = useState(false);
  const [gradeJurusanFilter, setGradeJurusanFilter] = useState("");
  const [showAddSubjectModal, setShowAddSubjectModal] = useState(false);
  const [subjectJurusanFilter, setSubjectJurusanFilter] = useState("");
  const [subjectSearch, setSubjectSearch] = useState("");
  const [showAddJurusanModal, setShowAddJurusanModal] = useState(false);
  const [showAddScheduleModal, setShowAddScheduleModal] = useState(false);
  const [scheduleFilters, setScheduleFilters] = useState({ search: "", gradeId: "", jurusanId: "", dayOfWeek: "" });
  const [showAddTeacherModal, setShowAddTeacherModal] = useState(false);
  const [addSubjectLoading, setAddSubjectLoading] = useState(false);
  const [addGradeLoading, setAddGradeLoading] = useState(false);
  const [addJurusanLoading, setAddJurusanLoading] = useState(false);
  const [addScheduleLoading, setAddScheduleLoading] = useState(false);
  const [teacherSearch, setTeacherSearch] = useState("");
  
  // Filter mapel berdasarkan jurusan kelas yang dipilih
  const filteredSubjectsForSchedule = useMemo(() => {
    if (!newSchedule.grade_id) return subjects;
    
    const selectedGrade = grades.find(g => g.id === newSchedule.grade_id);
    const gradeJurusanId = selectedGrade?.jurusan_id;
    
    if (!gradeJurusanId) {
      // Jika kelas tidak punya jurusan, tampilkan semua mapel tanpa jurusan
      return subjects.filter(s => !s.jurusan_id);
    }
    
    // Filter: tampilkan mapel yang jurusan_id match ATAU mapel tanpa jurusan (umum)
    return subjects.filter(s => s.jurusan_id === gradeJurusanId || !s.jurusan_id);
  }, [newSchedule.grade_id, subjects, grades]);
  
  const filteredTeachers = useMemo(() => {
    const query = teacherSearch.trim().toLocaleLowerCase();
    if (!query) return teachers;

    return teachers.filter((teacher) =>
      [teacher.name, teacher.nip, teacher.email, teacher.phone]
        .some((value) => value?.toLocaleLowerCase().includes(query))
    );
  }, [teachers, teacherSearch]);
  const filteredSubjects = useMemo(() => {
    const query = subjectSearch.trim().toLocaleLowerCase();
    const selectedJurusanName = jurusanList
      .find((jurusan) => jurusan.id === subjectJurusanFilter)
      ?.name.trim().toLocaleLowerCase();
    const scheduleMatchesJurusan = (schedule: GradeSchedule) => {
      const gradeJurusanId = grades.find((grade) => grade.id === schedule.grade_id)?.jurusan_id;
      if (gradeJurusanId) return gradeJurusanId === subjectJurusanFilter;

      return Boolean(
        selectedJurusanName &&
        schedule.jurusan_name?.trim().toLocaleLowerCase() === selectedJurusanName
      );
    };

    return subjects.filter((subject) => {
      const matchesJurusan = !subjectJurusanFilter ||
        subject.jurusan_id === subjectJurusanFilter ||
        gradeSchedules.some((schedule) => schedule.subject_id === subject.id && scheduleMatchesJurusan(schedule));
      const matchesSearch = !query || [subject.name, subject.code, subject.description]
        .some((value) => value?.toLocaleLowerCase().includes(query));

      return matchesJurusan && matchesSearch;
    });
  }, [subjectJurusanFilter, subjectSearch, subjects, jurusanList, gradeSchedules, grades]);

  // Add Room Modal State
  const [addRoomModal, setAddRoomModal] = useState({ open: false, name: "", room_code: "", geofence_radius: 150, geolocation: "" });
  const [editRoomModal, setEditRoomModal] = useState({ open: false, id: "", name: "", room_code: "", geofence_radius: 150, geolocation: "" });
  const [addRoomLoading, setAddRoomLoading] = useState(false);
  const [showMapPicker, setShowMapPicker] = useState(false);
  const [mapMode, setMapMode] = useState<'add' | 'edit'>('add');
  const [tempLocation, setTempLocation] = useState<{ lat: number; lng: number } | null>(null);

  // Reset Password Modal State
  const [resetPasswordModal, setResetPasswordModal] = useState<ResetPasswordModal>({
    open: false,
    teacherId: "",
    teacherName: "",
    teacherEmail: "",
  });
  const [resetPasswordLoading, setResetPasswordLoading] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  // Edit Teacher Modal State
  const [editTeacherModal, setEditTeacherModal] = useState<ResetPasswordModal & { teacherNip: string; newPassword: string; confirmNewPassword: string }>({
    open: false,
    teacherId: "",
    teacherName: "",
    teacherEmail: "",
    teacherNip: "",
    newPassword: "",
    confirmNewPassword: "",
  });
  const [editTeacherLoading, setEditTeacherLoading] = useState(false);

  // Add Teacher Form State
  const [newTeacherForm, setNewTeacherForm] = useState({
    name: "",
    nip: "",
    email: "",
    phone: "",
    password: "",
    confirmPassword: "",
  });
  const [addTeacherLoading, setAddTeacherLoading] = useState(false);

  // History Absensi State
  const [historyFilters, setHistoryFilters] = useState<AttendanceHistoryFilters>(() => createHistoryFilters());
  const [historyRetry, setHistoryRetry] = useState(0);
  const [historyResult, setHistoryResult] = useState<{
    query: string;
    retry: number;
    status: "loading" | "success" | "error";
    data: AttendanceSessionsResponse | null;
    error: string;
  }>({ query: "", retry: 0, status: "loading", data: null, error: "" });
  const [exportingHistory, setExportingHistory] = useState<HistoryExportFormat | null>(null);
  const [historyExportError, setHistoryExportError] = useState<{ query: string; message: string } | null>(null);
  const historyExportRequest = useRef<AbortController | null>(null);
  const historyQuery = useMemo(() => buildHistoryQuery(historyFilters), [historyFilters]);
  const historyLoading = historyResult.query !== historyQuery || historyResult.retry !== historyRetry || historyResult.status === "loading";
  const historyError = !historyLoading && historyResult.status === "error" ? historyResult.error : "";
  const historyData = !historyLoading && !historyError ? historyResult.data : null;
  const historyMonthDays = getHistoryMonthDays(historyFilters.year, historyFilters.month);
  const historyGrades = grades.filter((grade) => !historyFilters.jurusanId || grade.jurusan_id === historyFilters.jurusanId);
  const historySubjects = subjects.filter((subject) => !historyFilters.jurusanId || subject.jurusan_id === historyFilters.jurusanId);
  const historyYears = Array.from({ length: Math.max(4, currentTime.getFullYear() - 2024 + 2) }, (_, index) => 2024 + index);

  const updateHistoryFilters = (changes: Partial<AttendanceHistoryFilters>) => {
    setHistoryFilters((previous) => normalizeHistoryCalendar({ ...previous, ...changes }));
  };

  useEffect(() => {
    if (tab !== "laporan") return;
    const controller = new AbortController();
    setHistoryResult({ query: historyQuery, retry: historyRetry, status: "loading", data: null, error: "" });

    const loadHistory = async () => {
      try {
        const response = await api.get<AttendanceSessionsResponse>(`/reports/attendance/sessions?${historyQuery}`, {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setHistoryResult({ query: historyQuery, retry: historyRetry, status: "success", data: response.data, error: "" });
        }
      } catch (cause: unknown) {
        if (controller.signal.aborted) return;
        const message = await historyErrorMessage(cause, "Gagal memuat history absensi. Periksa koneksi lalu coba lagi.");
        if (!controller.signal.aborted) {
          setHistoryResult({ query: historyQuery, retry: historyRetry, status: "error", data: null, error: message });
        }
      }
    };

    void loadHistory();
    return () => controller.abort();
  }, [tab, historyQuery, historyRetry]);

  useEffect(() => {
    setExportingHistory(null);
    setHistoryExportError(null);
    return () => {
      historyExportRequest.current?.abort();
      historyExportRequest.current = null;
    };
  }, [tab, historyQuery]);

  const exportHistory = async (format: HistoryExportFormat) => {
    if (historyLoading || historyError || !historyData || historyExportRequest.current) return;
    const controller = new AbortController();
    historyExportRequest.current = controller;
    setExportingHistory(format);
    setHistoryExportError(null);
    let url: string | null = null;
    let link: HTMLAnchorElement | null = null;
    try {
      const response = await api.get<Blob>(`/reports/attendance/${format}?${historyQuery}`, {
        responseType: "blob",
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      url = window.URL.createObjectURL(response.data);
      link = document.createElement("a");
      link.href = url;
      const extension = format === "excel" ? "xlsx" : format;
      const period = historyFilters.filterType === "year" ? `${historyFilters.year}`
        : `${historyFilters.year}-${String(historyFilters.month).padStart(2, "0")}${historyFilters.filterType === "day" ? `-${String(historyFilters.day).padStart(2, "0")}` : historyFilters.filterType === "week" ? `_minggu-${historyFilters.week}` : ""}`;
      link.download = `history_absensi_${period}.${extension}`;
      document.body.appendChild(link);
      link.click();
    } catch (cause: unknown) {
      if (controller.signal.aborted) return;
      const message = await historyErrorMessage(cause, "Gagal mengekspor history absensi. Silakan coba lagi.");
      if (!controller.signal.aborted) {
        setHistoryExportError({ query: historyQuery, message });
        error(message);
      }
    } finally {
      link?.remove();
      if (url) window.URL.revokeObjectURL(url);
      if (historyExportRequest.current === controller) {
        historyExportRequest.current = null;
        setExportingHistory(null);
      }
    }
  };

  // Theme
  const { theme, toggleTheme } = useTheme();

  // Animated Confirmation Modals
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; name: string; type: 'jurusan' | 'subject' | 'grade' | 'teacher' | 'room' | 'schedule' | 'leave' } | null>(null);
  const [confirmEdit, setConfirmEdit] = useState<{ id: string; name: string; type: string; onConfirm: () => void } | null>(null);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const { toasts, success, error } = useToast();

  const showDeleteConfirm = (id: string, name: string, type: 'jurusan' | 'subject' | 'grade' | 'teacher' | 'room' | 'schedule' | 'leave') => {
    setConfirmDelete({ id, name, type });
  };

  const showToast = (message: string, type: 'success' | 'error') => {
    if (type === 'success') success(message);
    else error(message);
  };

  const handleDeleteConfirm = async () => {
    if (!confirmDelete) return;
    try {
      console.log('[DELETE] Attempting to delete:', confirmDelete.type, confirmDelete.id);
      // Map type to correct endpoint
      const endpointMap: Record<string, string> = {
        jurusan: 'jurusan',
        subject: 'subjects',
        grade: 'grades',
        teacher: 'teachers',
        room: 'rooms',
        schedule: 'grade-schedules',
        leave: 'leaves',
      };
      const endpoint = endpointMap[confirmDelete.type] || confirmDelete.type;
      await api.delete(`/admin/${endpoint}/${confirmDelete.id}`);
      console.log('[DELETE] Success:', confirmDelete.type, confirmDelete.id);
      // Refresh data
      if (confirmDelete.type === 'jurusan') {
        const res = await api.get("/admin/jurusan");
        setJurusanList(res.data?.jurusan || []);
      } else if (confirmDelete.type === 'subject') {
        const res = await api.get("/admin/subjects");
        setSubjects(res.data?.subjects || []);
      } else if (confirmDelete.type === 'grade') {
        const res = await api.get("/admin/grades");
        setGrades(res.data?.grades || []);
      } else if (confirmDelete.type === 'teacher') {
        const res = await api.get("/admin/teachers");
        setTeachers(res.data?.teachers || []);
      } else if (confirmDelete.type === 'room') {
        const res = await api.get("/admin/rooms");
        setRooms(res.data?.rooms || []);
      } else if (confirmDelete.type === 'schedule') {
        const res = await api.get("/admin/grade-schedules");
        setGradeSchedules(res.data?.grade_schedules || []);
      } else if (confirmDelete.type === 'leave') {
        const res = await api.get("/admin/leaves");
        setLeaves(res.data?.leaves || []);
      }
      showToast(`${confirmDelete.name} berhasil dihapus!`, 'success');
    } catch (err: any) {
      console.error('[DELETE] Error:', err.response?.status, err.response?.data, err.message);
      const detail = err?.response?.data?.detail || err?.message || 'Gagal menghapus data';
      showToast(detail, 'error');
    }
    setConfirmDelete(null);
  };

  const handleEditConfirm = () => {
    if (!confirmEdit) return;
    confirmEdit.onConfirm();
    showToast(`${confirmEdit.name} berhasil diperbarui!`, 'success');
    setConfirmEdit(null);
  };

  const loadDashboard = async () => {
    setLoading(true);
    // Use allSettled so ONE failing endpoint doesn't blank the whole dashboard.
    // Each section loads independently; failures are collected and reported.
    const requests: Array<{ key: string; call: Promise<any>; apply: (data: any) => void }> = [
      { key: "teachers", call: api.get("/admin/teachers"), apply: (d) => setTeachers(d?.teachers || []) },
      { key: "rooms", call: api.get("/admin/rooms"), apply: (d) => setRooms(d?.rooms || []) },
      { key: "leaves", call: api.get("/admin/leaves"), apply: (d) => setLeaves(d?.leaves || []) },
      { key: "stats", call: api.get("/admin/stats/daily"), apply: (d) => setStats(d?.stats || { total: 0, on_time: 0, late: 0 }) },
      { key: "subjects", call: api.get("/admin/subjects"), apply: (d) => setSubjects(d?.subjects || []) },
      { key: "grades", call: api.get("/admin/grades"), apply: (d) => setGrades(d?.grades || []) },
      { key: "grade-schedules", call: api.get("/admin/grade-schedules"), apply: (d) => setGradeSchedules(d?.grade_schedules || []) },
      { key: "jurusan", call: api.get("/admin/jurusan"), apply: (d) => setJurusanList(d?.jurusan || []) },
    ];

    const results = await Promise.allSettled(requests.map((r) => r.call));
    const failed: string[] = [];

    results.forEach((res, i) => {
      if (res.status === "fulfilled") {
        try {
          requests[i].apply(res.value?.data);
        } catch (e) {
          console.error(`[DASH] apply failed for ${requests[i].key}:`, e);
        }
      } else {
        const err = res.reason;
        const status = err?.response?.status;
        const detail = err?.response?.data?.detail || err?.message || err?.code;
        console.error(`[DASH] ${requests[i].key} failed:`, status, detail);
        failed.push(`${requests[i].key}${status ? ` (${status})` : ""}`);
      }
    });

    if (failed.length) {
      setMsg(
        `Sebagian data gagal dimuat: ${failed.join(", ")}. ` +
        `Periksa koneksi ke backend dan pastikan URL API diakhiri /api.`
      );
    } else {
      setMsg("");
    }
    setLoading(false);
  };

  useEffect(() => {
    loadDashboard();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const generateQR = async (scheduleId: string) => {
    setGeneratingId(scheduleId);
    try {
      // Use new /qr/generate/lookup endpoint for short token (~50 chars)
      const res = await api.post("/qr/generate/lookup", { schedule_id: scheduleId });
      setQrToken(res.data.token);
      const schedule = gradeSchedules.find((x) => x.id === scheduleId);
      if (schedule) {
        setQrRoom(`${schedule.grade_name} - ${schedule.subject_name} (${schedule.jurusan_name || 'Jurusan TBA'})`);
      } else {
        setQrRoom("QR Token");
      }
      setCopied(false);
      setQrModalOpen(true);
      showToast("QR token berhasil digenerate (token pendek, scan lebih cepat)!", "success");
    } catch (err: any) {
      const errorMsg = err?.response?.data?.detail || "Gagal generate QR token";
      showToast(errorMsg, "error");
    } finally {
      setGeneratingId(null);
    }
  };

  const copyToken = async () => {
    try {
      await navigator.clipboard.writeText(qrToken);
      setCopied(true);
    } catch {
      // clipboard tidak tersedia
    }
  };

  const decideLeave = async (id: string, approve: boolean) => {
    try {
      console.log('[DECIDE LEAVE] ID:', id, 'Approve:', approve);
      await api.post(`/admin/leaves/approve?leave_id=${id}&approve=${approve}`);
      setLeaves((prev) =>
        prev.map((l) => (l.id === id ? { ...l, status: approve ? "approved" : "rejected" } : l))
      );
      showToast(`Izin ${approve ? "disetujui" : "ditolak"}!`, "success");
    } catch (err: any) {
      console.error('[DECIDE LEAVE] Error:', err.response?.status, err.response?.data);
      showToast(err?.response?.data?.detail || "Gagal memproses izin", "error");
    }
  };

  const addSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSubject.name || !newSubject.code) {
      showToast("Nama dan kode mata pelajaran wajib diisi", "error");
      setShowAddSubjectModal(false);
      return;
    }
    if (!newSubject.jurusan_id) {
      showToast("Pilih jurusan dulu untuk mapel ini", "error");
      setShowAddSubjectModal(false);
      return;
    }
    setAddSubjectLoading(true);
    try {
      console.log('[ADD SUBJECT] Payload:', newSubject);
      await api.post("/admin/subjects", newSubject);
      const res = await api.get("/admin/subjects");
      setSubjects(res.data?.subjects || []);
      setNewSubject({ name: "", code: "", description: "", jurusan_id: "" });
      showToast("Mata pelajaran berhasil ditambahkan!", "success");
      setShowAddSubjectModal(false);
    } catch (err: any) {
      console.error('[ADD SUBJECT] Error:', err.response?.status, err.response?.data);
      showToast(err?.response?.data?.detail || "Gagal menambah mata pelajaran", "error");
      setShowAddSubjectModal(false);
    } finally {
      setAddSubjectLoading(false);
    }
  };

  const addGrade = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGrade.name) {
      showToast("Nama kelas wajib diisi", "error");
      setShowAddGradeModal(false);
      return;
    }
    if (!newGrade.jurusan_id) {
      showToast("Pilih jurusan dulu untuk kelas ini", "error");
      setShowAddGradeModal(false);
      return;
    }
    setAddGradeLoading(true);
    try {
      console.log('[ADD GRADE] Payload:', newGrade);
      const jurDetail = await api.get(`/admin/jurusan/${newGrade.jurusan_id}`);
      const school_id = jurDetail.data?.jurusan?.school_id;
      console.log('[ADD GRADE] school_id:', school_id);
      await api.post("/admin/grades", { ...newGrade, school_id });
      const res = await api.get("/admin/grades");
      setGrades(res.data?.grades || []);
      setNewGrade({ name: "", grade_level: 1, jurusan_id: "" });
      showToast("Kelas berhasil ditambahkan!", "success");
      setShowAddGradeModal(false);
    } catch (err: any) {
      console.error('[ADD GRADE] Error:', err.response?.status, err.response?.data);
      showToast(err?.response?.data?.detail || "Gagal menambah kelas", "error");
      setShowAddGradeModal(false);
    } finally {
      setAddGradeLoading(false);
    }
  };

  const addJurusan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newJurusan.name || !newJurusan.code) {
      showToast("Nama dan kode jurusan wajib diisi", "error");
      setShowAddJurusanModal(false);
      return;
    }
    setAddJurusanLoading(true);
    try {
      console.log('[ADD JURUSAN] Payload:', newJurusan);
      // school_id default: ambil dari jurusan pertama yang ada
      let school_id: string | undefined = undefined;
      if (jurusanList[0]) {
        const jurDetail = await api.get(`/admin/jurusan/${jurusanList[0].id}`);
        school_id = jurDetail.data?.jurusan?.school_id;
        console.log('[ADD JURUSAN] school_id from first jurusan:', school_id);
      }
      const payload = { ...newJurusan, school_id };
      console.log('[ADD JURUSAN] Final payload:', payload);
      await api.post("/admin/jurusan", payload);
      const res = await api.get("/admin/jurusan");
      setJurusanList(res.data?.jurusan || []);
      setNewJurusan({ name: "", code: "", description: "" });
      showToast("Jurusan berhasil ditambahkan!", "success");
      setShowAddJurusanModal(false);
    } catch (err: any) {
      console.error('[ADD JURUSAN] Error:', err.response?.status, err.response?.data);
      showToast(err?.response?.data?.detail || "Gagal menambah jurusan", "error");
      setShowAddJurusanModal(false);
    } finally {
      setAddJurusanLoading(false);
    }
  };

  const addRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addRoomModal.name || !addRoomModal.room_code) return;
    setAddRoomLoading(true);
    try {
      console.log('[ADD ROOM] Payload:', addRoomModal);
      // Get valid school_id from first jurusan
      let school_id = "3e647ebf-beb7-476b-912b-4560e049f7cc"; // default school_id
      if (jurusanList[0]) {
        const jurDetail = await api.get(`/admin/jurusan/${jurusanList[0].id}`);
        school_id = jurDetail.data?.jurusan?.school_id || school_id;
      }
      console.log('[ADD ROOM] Using school_id:', school_id);
      await api.post("/admin/rooms", {
        name: addRoomModal.name,
        room_code: addRoomModal.room_code,
        geofence_radius: addRoomModal.geofence_radius,
        geolocation: addRoomModal.geolocation,
        school_id,
      });
      const res = await api.get("/admin/rooms");
      setRooms(res.data?.rooms || []);
      setAddRoomModal({ open: false, name: "", room_code: "", geofence_radius: 150, geolocation: "" });
      showToast("Ruangan berhasil ditambah!", 'success');
    } catch (err: any) {
      console.error('[ADD ROOM] Error:', err.response?.status, err.response?.data);
      showToast(err?.response?.data?.detail || "Gagal menambah ruangan", 'error');
      setAddRoomModal({ open: false, name: "", room_code: "", geofence_radius: 150, geolocation: "" });
    } finally {
      setAddRoomLoading(false);
    }
  };

  const updateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editRoomModal.id) return;
    try {
      console.log('[UPDATE ROOM] ID:', editRoomModal.id, 'Payload:', editRoomModal);
      await api.put(`/admin/rooms/${editRoomModal.id}`, {
        name: editRoomModal.name,
        room_code: editRoomModal.room_code,
        geofence_radius: editRoomModal.geofence_radius,
        geolocation: editRoomModal.geolocation,
      });
      const res = await api.get("/admin/rooms");
      setRooms(res.data?.rooms || []);
      setEditRoomModal({ open: false, id: "", name: "", room_code: "", geofence_radius: 150, geolocation: "" });
      showToast("Ruangan berhasil diupdate!", 'success');
    } catch (err: any) {
      console.error('[UPDATE ROOM] Error:', err.response?.status, err.response?.data);
      showToast(err?.response?.data?.detail || "Gagal mengupdate ruangan", 'error');
    }
  };

  const deleteRoom = async (id: string, name: string) => {
    showDeleteConfirm(id, name, 'room');
  };

  const deleteJurusan = async (id: string, name: string) => {
    showDeleteConfirm(id, name, 'jurusan');
  };

  const deleteSubject = async (id: string, name: string) => {
    showDeleteConfirm(id, name, 'subject');
  };

  const deleteGrade = async (id: string, name: string) => {
    showDeleteConfirm(id, name, 'grade');
  };

  const deleteSchedule = async (id: string) => {
    console.log('[DELETE SCHEDULE] ID:', id);
    const schedule = gradeSchedules.find(s => s.id === id);
    const name = schedule
      ? `${schedule.grade_name || 'Kelas'} - ${schedule.subject_name || 'Mapel'} (${schedule.day_of_week} ${schedule.start_time}-${schedule.end_time})`
      : 'Jadwal';
    showDeleteConfirm(id, name, 'schedule');
  };

  const addSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSchedule.grade_id || !newSchedule.subject_id || !newSchedule.teacher_id) return;

    // Validate: Mapel dan Kelas harus satu jurusan
    const grade = grades.find(g => g.id === newSchedule.grade_id);
    const subject = subjects.find(s => s.id === newSchedule.subject_id);
    if (grade?.jurusan_id && subject?.jurusan_id && grade.jurusan_id !== subject.jurusan_id) {
      showToast("Mapel dan kelas harus satu jurusan!", 'error');
      setShowAddScheduleModal(false);
      return;
    }

    setAddScheduleLoading(true);
    try {
      console.log('[ADD SCHEDULE] Payload:', newSchedule);
      await api.post("/admin/grade-schedules", newSchedule);
      const res = await api.get("/admin/grade-schedules");
      setGradeSchedules(res.data?.grade_schedules || []);
      // Reset filters to show the new schedule
      setScheduleFilters({ search: "", jurusanId: "", gradeId: "", dayOfWeek: "" });
      setNewSchedule({
        grade_id: "",
        subject_id: "",
        teacher_id: "",
        day_of_week: "Senin",
        start_time: "07:00",
        end_time: "12:00",
        room_id: "",
      });
      showToast("Jadwal kelas berhasil ditambah!", 'success');
      setShowAddScheduleModal(false);
    } catch (err: any) {
      console.error('[ADD SCHEDULE] Error:', err.response?.status, err.response?.data);
      showToast(err?.response?.data?.detail || "Gagal menambah jadwal kelas", 'error');
      setShowAddScheduleModal(false);
    } finally {
      setAddScheduleLoading(false);
    }
  };

  const openResetPassword = (teacher: Teacher) => {
    setResetPasswordModal({
      open: true,
      teacherId: teacher.id,
      teacherName: teacher.name,
      teacherEmail: teacher.email,
    });
    setNewPassword("");
    setConfirmPassword("");
  };

  const openEditTeacher = (teacher: Teacher) => {
    setEditTeacherModal({
      open: true,
      teacherId: teacher.id,
      teacherName: teacher.name,
      teacherEmail: teacher.email,
      teacherNip: teacher.nip,
      newPassword: "",
      confirmNewPassword: "",
    });
  };

  const handleEditTeacher = async (e: React.FormEvent) => {
    e.preventDefault();
    setEditTeacherLoading(true);
    try {
      console.log('[EDIT TEACHER] ID:', editTeacherModal.teacherId, 'Payload:', editTeacherModal);
      const updateData: any = {
        name: editTeacherModal.teacherName,
        email: editTeacherModal.teacherEmail,
        nip: editTeacherModal.teacherNip,
      };

      // Only include password if changed
      if (editTeacherModal.newPassword && editTeacherModal.newPassword.length >= 6) {
        if (editTeacherModal.newPassword !== editTeacherModal.confirmNewPassword) {
          showToast("Konfirmasi password tidak cocok", 'error');
          setEditTeacherLoading(false);
          return;
        }
        updateData.password = editTeacherModal.newPassword;
      }

      await api.put(`/admin/teachers/${editTeacherModal.teacherId}`, updateData);
      showToast(`${editTeacherModal.teacherName} berhasil diperbarui!`, 'success');
      setEditTeacherModal({ open: false, teacherId: "", teacherName: "", teacherEmail: "", teacherNip: "", newPassword: "", confirmNewPassword: "" });
      // Reload teachers
      const res = await api.get("/admin/teachers");
      setTeachers(res.data?.teachers || []);
    } catch (err: any) {
      console.error('[EDIT TEACHER] Error:', err.response?.status, err.response?.data);
      showToast(err.response?.data?.detail || "Gagal mengupdate data guru", 'error');
    } finally {
      setEditTeacherLoading(false);
    }
  };

  const handleDeleteTeacher = async (teacherId: string, teacherName: string) => {
    showDeleteConfirm(teacherId, teacherName, 'teacher');
  };

  const handleAddTeacher = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTeacherForm.name || !newTeacherForm.nip || !newTeacherForm.email) {
      showToast("Nama, NIP, dan Email wajib diisi", "error");
      setShowAddTeacherModal(false);
      return;
    }
    if (newTeacherForm.password.length < 6) {
      showToast("Password minimal 6 karakter", "error");
      setShowAddTeacherModal(false);
      return;
    }
    if (newTeacherForm.password !== newTeacherForm.confirmPassword) {
      showToast("Password tidak cocok", "error");
      setShowAddTeacherModal(false);
      return;
    }

    setAddTeacherLoading(true);
    try {
      await api.post("/admin/teachers", {
        name: newTeacherForm.name,
        nip: newTeacherForm.nip,
        email: newTeacherForm.email,
        phone: newTeacherForm.phone || undefined,
        password: newTeacherForm.password,
      });
      showToast(`Guru ${newTeacherForm.name} berhasil ditambahkan`, 'success');
      setNewTeacherForm({ name: "", nip: "", email: "", phone: "", password: "", confirmPassword: "" });
      setShowAddTeacherModal(false);
      // Reload teachers
      const res = await api.get("/admin/teachers");
      setTeachers(res.data?.teachers || []);
    } catch (err: any) {
      showToast(err.response?.data?.detail || "Gagal menambah guru", 'error');
      setShowAddTeacherModal(false);
    } finally {
      setAddTeacherLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 6) {
      showToast("Password minimal 6 karakter", "error");
      return;
    }
    if (newPassword !== confirmPassword) {
      showToast("Password tidak cocok", "error");
      return;
    }

    setResetPasswordLoading(true);
    try {
      await api.post("/admin/teachers/reset-password", {
        teacher_id: resetPasswordModal.teacherId,
        new_password: newPassword,
      });
      showToast(`Password guru ${resetPasswordModal.teacherName} berhasil direset`, "success");
      setResetPasswordModal({ open: false, teacherId: "", teacherName: "", teacherEmail: "" });
    } catch (err: any) {
      showToast(err.response?.data?.detail || "Gagal mereset password", "error");
    } finally {
      setResetPasswordLoading(false);
    }
  };

  const pending = useMemo(() => leaves.filter((l) => l.status === "pending"), [leaves]);

  const nav = (id: Tab, label: string, Icon: typeof LayoutDashboard) => (
    <button
      key={id}
      onClick={() => {
        setTab(id);
        localStorage.setItem("sipguru-active-tab", id);
        setMobileSidebarOpen(false);
      }}
      className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors duration-200 ${
        tab === id
          ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 font-semibold"
          : "text-gray-600 hover:bg-gray-50 dark:text-gray-400 dark:hover:bg-white/5"
      }`}
    >
      <Icon className="w-5 h-5" />
      <span className="font-medium">{label}</span>
    </button>
  );

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-stone-950">
      {/* Mobile sidebar overlay */}
      {mobileSidebarOpen && (
        <div
          className="fixed inset-0 bg-black/50 z-40 lg:hidden"
          onClick={() => setMobileSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Mobile sidebar drawer */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-72 bg-white dark:bg-stone-900 border-r border-gray-200 dark:border-stone-800 shadow-xl transform transition-transform duration-300 ease-in-out lg:hidden ${
          mobileSidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
        aria-label="Mobile navigation"
      >
        <div className="flex flex-col h-full">
          {/* Header with logo and close button */}
          <div className="p-6 border-b border-gray-200 dark:border-stone-800 flex items-center justify-between">
            <h1 className="text-2xl font-bold bg-gradient-to-r from-emerald-600 to-emerald-500 bg-clip-text text-transparent">
              SIPGURU
            </h1>
            <button
              onClick={() => setMobileSidebarOpen(false)}
              className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 hover:bg-gray-100 dark:hover:bg-white/10 rounded-lg transition-colors"
              aria-label="Tutup menu"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Navigation tabs */}
          <nav className="flex-1 p-4 space-y-2 overflow-y-auto">
            {tabs.map(({ id, label, Icon }) => (
              <button
                key={id}
                onClick={() => {
                  setTab(id);
                  localStorage.setItem("sipguru-active-tab", id);
                  setMobileSidebarOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors duration-200 ${
                  tab === id
                    ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 font-semibold"
                    : "text-gray-600 hover:bg-gray-50 dark:text-gray-400 dark:hover:bg-white/5"
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="font-medium">{label}</span>
              </button>
            ))}
          </nav>

          {/* Profile section at bottom */}
          <div className="p-4 border-t border-gray-200 dark:border-stone-800 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-gradient-to-tr from-emerald-600 to-emerald-500 rounded-full flex items-center justify-center text-white shadow-emerald-glow">
                <span className="font-bold">{user?.name?.charAt(0) || "A"}</span>
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate text-gray-900 dark:text-white">{user?.name}</p>
                <p className="text-xs text-gray-500 dark:text-gray-400 truncate">{user?.email}</p>
              </div>
            </div>
            <div className="flex items-center gap-2 pt-2 border-t border-gray-100 dark:border-stone-800">
              <button
                onClick={toggleTheme}
                className="flex-1 flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-stone-800 rounded-lg hover:bg-gray-200 dark:hover:bg-stone-700 transition-colors"
                title={theme === "dark" ? "Mode Terang" : "Mode Gelap"}
              >
                {theme === "dark" ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                <span>{theme === "dark" ? "Terang" : "Gelap"}</span>
              </button>
              <button
                onClick={() => { setShowLogoutConfirm(true); setMobileSidebarOpen(false); }}
                className="flex-1 flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/30 rounded-lg hover:bg-red-100 dark:hover:bg-red-950/50 transition-colors"
                title="Keluar"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Keluar</span>
              </button>
            </div>
          </div>
        </div>
      </aside>

      <div className="flex h-screen lg:flex">
        {/* Desktop Sidebar */}
        <div className="w-64 bg-white dark:bg-stone-900 border-r border-gray-200 dark:border-stone-800 hidden lg:flex flex-col shadow-card dark:shadow-none">
          <div className="p-6 border-b border-gray-200 dark:border-stone-800">
            <h1 className="text-2xl font-bold bg-gradient-to-r from-emerald-600 to-emerald-500 bg-clip-text text-transparent">
              SIPGURU
            </h1>
            <p className="text-sm text-gray-600 dark:text-gray-400">Admin Dashboard</p>
          </div>
          <nav className="flex-1 p-4 space-y-2 overflow-y-auto max-h-[calc(100vh-200px)]">
            {tabs.map(({ id, label, Icon }) => nav(id, label, Icon))}
          </nav>
          <div className="p-4 border-t border-gray-200 dark:border-stone-800">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-gradient-to-tr from-emerald-600 to-emerald-500 rounded-full flex items-center justify-center text-white shadow-emerald-glow">
                <span className="font-bold">{user?.name?.charAt(0) || "A"}</span>
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate text-gray-900 dark:text-white">{user?.name}</p>
                <p className="text-xs text-gray-500 dark:text-gray-400 truncate">{user?.email}</p>
              </div>
              <button
                onClick={() => setShowLogoutConfirm(true)}
                className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors dark:hover:bg-red-950/30"
                title="Keluar"
              >
                <LogOut className="w-4 h-4" />
              </button>
              {/* Theme Toggle */}
              <button
                onClick={toggleTheme}
                className="p-2 text-gray-400 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors dark:hover:bg-emerald-950/30"
                title={theme === "dark" ? "Mode Terang" : "Mode Gelap"}
              >
                {theme === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </div>

        {/* Main Content Area */}
        <div className="flex-1 flex flex-col overflow-hidden lg:overflow-y-auto">
          {/* Mobile Top Bar with Burger Menu */}
          <header className="lg:hidden bg-white dark:bg-stone-900 border-b border-gray-200 dark:border-stone-800 p-3 sm:p-4 sticky top-0 z-30 shadow-sm">
            <div className="flex items-center justify-between gap-2 sm:gap-3">
              <button
                onClick={() => setMobileSidebarOpen(true)}
                className="p-2 text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-white/10 rounded-lg transition-colors shrink-0"
                aria-label="Buka menu"
                aria-expanded={mobileSidebarOpen}
              >
                <Menu className="w-5 h-5 sm:w-6 sm:h-6" />
              </button>
              <h1 className="text-base sm:text-xl font-bold bg-gradient-to-r from-emerald-600 to-emerald-500 bg-clip-text text-transparent truncate">
                SIPGURU
              </h1>
              <div className="text-right shrink-0">
                <div className="text-[10px] sm:text-xs text-gray-600 dark:text-gray-400">
                  {currentTime.toLocaleDateString("id-ID", { weekday: "short", day: "numeric", month: "short", year: "numeric" })}
                </div>
                <div className="text-[10px] sm:text-xs font-mono text-emerald-600 dark:text-emerald-400 font-semibold">
                  {currentTime.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                </div>
              </div>
            </div>
          </header>

          {/* Scrollable Content */}
          <div className="flex-1 overflow-y-auto bg-gray-50/50 dark:bg-stone-950/50 p-4 lg:p-8 animate-in fade-in duration-500 motion-reduce:animate-none">
            <div className="flex justify-between items-center mb-6 md:mb-8">
              <h2 className="text-xl md:text-2xl font-bold text-gray-900 dark:text-white">
                {tab === "dashboard"
                  ? "Dashboard"
                  : tab === "guru"
                  ? "Data Guru"
                  : tab === "qr"
                  ? "QR Ruangan"
                  : tab === "izin"
                  ? "Permohonan Izin"
                  : tab === "mapel"
                  ? "Mata Pelajaran"
                  : tab === "kelas"
                  ? "Kelas"
                  : tab === "jurusan"
                  ? "Jurusan"
                  : tab === "jadwal"
                  ? "Jadwal Kelas"
                  : tab === "laporan"
                  ? "History Absensi"
                  : "Dashboard"}
              </h2>
              <div className="text-xs lg:text-sm text-gray-600 dark:text-gray-400 flex flex-col items-end gap-1 hidden lg:block">
                <div>{currentTime.toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</div>
                <div className="text-xs font-mono text-gray-500 dark:text-gray-500">
                  {currentTime.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                </div>
              </div>
            </div>

            {msg && (
              <div className="mb-4 p-3 bg-red-50 dark:bg-red-950/20 text-red-700 dark:text-red-300 rounded-xl text-sm border border-red-100 dark:border-red-900/30">
                {msg}
              </div>
            )}

            {tab === "dashboard" && (
              <>
                {/* Stats Grid - Responsive: 1 col mobile, 2 col tablet (sm), 4 col desktop (lg) */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 lg:gap-6 mb-6 lg:mb-8 animate-in slide-in-from-bottom-4 duration-500 motion-reduce:animate-none">
                  {[
                    { label: "Total Guru", value: teachers.length, icon: Users, bg: "bg-emerald-500" },
                    { label: "Hari Ini Presensi", value: stats.total, icon: CheckCircle, bg: "bg-green-500" },
                    { label: "Terlambat", value: stats.late, icon: Clock, bg: "bg-amber-500" },
                    { label: "Izin Pending", value: pending.length, icon: Calendar, bg: "bg-blue-500" },
                  ].map(({ label, value, icon: Icon, bg }) => (
                    <div key={label} className="glass-card-light p-4 lg:p-6 transition-colors duration-300 hover:-translate-y-1 hover:shadow-lg motion-reduce:transition-none motion-reduce:hover:translate-y-0 motion-reduce:hover:shadow-none">
                      <div className="flex items-center gap-3 lg:gap-4">
                        <div className={`p-3 rounded-xl ${bg} text-white shadow-lg`}>
                          <Icon className="w-5 h-5 lg:w-6 lg:h-6" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm text-gray-600 dark:text-gray-400 truncate">{label}</p>
                          <p className="text-xl lg:text-2xl font-bold text-gray-900 dark:text-white">{loading ? "…" : value}</p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Teachers List */}
                <div className="glass-card-light overflow-hidden animate-in slide-in-from-bottom-4 duration-500 delay-100 motion-reduce:animate-none">
                  <div className="p-4 lg:p-6 border-b border-gray-100 dark:border-gray-800">
                    <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Daftar Guru</h3>
                  </div>
                  <div className="divide-y divide-gray-100 dark:divide-gray-800">
                    {teachers.length === 0 && (
                      <p className="p-4 text-sm text-gray-500 dark:text-gray-400">
                        {loading ? "Memuat..." : "Belum ada data guru."}
                      </p>
                    )}
                    {teachers.map((t) => (
                      <div key={t.id} className="p-4 flex items-center justify-between hover:bg-gray-50 dark:hover:bg-white/5 transition-colors">
                        <div className="flex items-center gap-3 lg:gap-4 min-w-0">
                          <div className="w-10 h-10 flex-shrink-0 bg-gray-100 dark:bg-gray-800 rounded-full flex items-center justify-center">
                            <span className="font-bold text-gray-600 dark:text-gray-300">{t.name.charAt(0)}</span>
                          </div>
                          <div className="min-w-0">
                            <p className="font-medium text-gray-900 dark:text-white truncate">{t.name}</p>
                            <p className="text-sm text-gray-600 dark:text-gray-400 truncate">{t.nip} • {t.email}</p>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}

            {tab === "guru" && (
              <div className="space-y-4 animate-in slide-in-from-bottom-4 duration-500 motion-reduce:animate-none">
                {/* Tombol Tambah Guru */}
                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => setShowAddTeacherModal(true)}
                    className="btn-primary flex items-center gap-2 px-4 py-2.5 text-sm font-medium"
                  >
                    <Users className="w-4 h-4" />
                    Tambah Guru
                  </button>
                </div>

                {/* Search Bar */}
                <div className="glass-card-light p-3 sm:p-4">
                  <div className="relative">
                    <label htmlFor="teacher-search" className="sr-only">Cari guru</label>
                    <input
                      id="teacher-search"
                      type="search"
                      value={teacherSearch}
                      onChange={(e) => setTeacherSearch(e.target.value)}
                      placeholder="Cari nama, NIP, atau email guru..."
                      className="w-full min-h-[44px] px-4 pl-10 pr-10 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 dark:focus-visible:outline-emerald-400"
                    />
                    <svg className="w-4 h-4 text-gray-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                    </svg>
                    {teacherSearch && (
                      <button
                        type="button"
                        onClick={() => setTeacherSearch("")}
                        aria-label="Hapus pencarian"
                        className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-gray-500 hover:text-gray-800 dark:hover:text-white rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Daftar Guru */}
                <div className="glass-card-light overflow-hidden animate-in slide-in-from-bottom-4 duration-500">
                  <div className="p-6 border-b border-gray-100 dark:border-gray-800">
                    <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Daftar Guru</h3>
                  </div>
                  <div className="divide-y divide-gray-100 dark:divide-gray-800">
                    {filteredTeachers.length === 0 && (
                      <p className="p-4 text-sm text-gray-500 dark:text-gray-400">
                        {teacherSearch.trim()
                          ? "Tidak ada guru yang sesuai pencarian."
                          : (loading ? "Memuat..." : "Belum ada data guru.")}
                      </p>
                    )}
                    {filteredTeachers.map((t) => (
                      <div key={t.id} className="p-4 hover:bg-gray-50 dark:hover:bg-white/5 transition-colors group">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-4">
                            <div className="w-10 h-10 bg-gray-100 dark:bg-gray-800 rounded-full flex items-center justify-center">
                              <span className="font-bold text-gray-600 dark:text-gray-300">{t.name.charAt(0)}</span>
                            </div>
                            <div>
                              <p className="font-medium text-gray-900 dark:text-white">{t.name}</p>
                              <p className="text-xs text-gray-600 dark:text-gray-400">{t.nip} • {t.email}</p>
                            </div>
                          </div>
                          <div className="flex gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                            <button
                              onClick={() => openResetPassword(t)}
                              className="px-3 py-1 text-sm bg-emerald-100 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 rounded-lg hover:bg-emerald-200 dark:hover:bg-emerald-950/50 transition-colors"
                            >
                              Reset Password
                            </button>
                            <button
                              onClick={() => openEditTeacher(t)}
                              className="px-3 py-1 text-sm bg-blue-100 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300 rounded-lg hover:bg-blue-200 dark:hover:bg-blue-950/50 transition-colors"
                            >
                              Edit
                            </button>
                            <button
                              onClick={() => handleDeleteTeacher(t.id, t.name)}
                              className="px-3 py-1 text-sm bg-red-100 dark:bg-red-950/30 text-red-700 dark:text-red-300 rounded-lg hover:bg-red-200 dark:hover:bg-red-950/50 transition-colors"
                            >
                              Hapus
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {tab === "qr" && (
              <div className="space-y-4 animate-in slide-in-from-bottom-4 duration-500 motion-reduce:animate-none">
                <div role="group" aria-label="Bagian QR Ruangan" className="grid grid-cols-2 gap-3">
                  <button
                    id="qr-room-tab-qr"
                    type="button"
                    aria-pressed={qrPanel === "qr"}
                    onClick={() => setQrPanel("qr")}
                    className={`flex min-h-12 items-center justify-center gap-2 rounded-xl border px-3 py-3 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${qrPanel === "qr" ? "border-emerald-600 bg-emerald-600 text-white" : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-stone-900 dark:text-gray-300 dark:hover:bg-white/5"}`}
                  >
                    <QrCode className="h-4 w-4 shrink-0" />
                    <span>QR Ruangan</span>
                  </button>
                  <button
                    id="qr-room-tab-rooms"
                    type="button"
                    aria-pressed={qrPanel === "rooms"}
                    onClick={() => setQrPanel("rooms")}
                    className={`flex min-h-12 items-center justify-center gap-2 rounded-xl border px-3 py-3 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${qrPanel === "rooms" ? "border-emerald-600 bg-emerald-600 text-white" : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-stone-900 dark:text-gray-300 dark:hover:bg-white/5"}`}
                  >
                    <MapPin className="h-4 w-4 shrink-0" />
                    <span>Daftar Ruangan</span>
                  </button>
                </div>

                {qrPanel === "qr" && (
                  <div id="qr-room-panel-qr" className="glass-card-light p-4 sm:p-6">
                  <div className="mb-4">
                    <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Generate QR Absensi</h3>
                    <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                      Pilih jadwal kelas untuk generate token QR. Token berlaku 30 detik.
                    </p>
                  </div>
                  {/* Search & Filter - same style as Jadwal Kelas tab */}
                  <div className="mb-4 glass-card-light p-3 sm:p-4">
                    <div className="space-y-3">
                      {/* Search Bar */}
                      <div className="relative">
                        <input
                          type="text"
                          placeholder="Cari kelas, mapel, atau guru..."
                          value={qrFilters.search}
                          onChange={(e) => setQrFilters({ ...qrFilters, search: e.target.value })}
                          className="w-full min-h-[40px] px-4 py-2 pl-10 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                        />
                        <svg className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                        </svg>
                      </div>
                      {/* Filter Dropdowns */}
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        <div className="relative">
                          <label htmlFor="qr-jurusan-filter" className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                            Jurusan
                          </label>
                          <select
                            id="qr-jurusan-filter"
                            value={qrFilters.jurusanId}
                            onChange={(e) => setQrFilters({ ...qrFilters, jurusanId: e.target.value })}
                            className="w-full min-h-[40px] px-3 py-2 pr-8 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none appearance-none"
                          >
                            <option value="">Semua Jurusan</option>
                            {jurusanList.map((j) => (
                              <option key={j.id} value={j.id}>{j.name} ({j.code})</option>
                            ))}
                          </select>
                          <ChevronDown className="w-4 h-4 text-gray-500 absolute right-2.5 top-[2.15rem] -translate-y-1/2 pointer-events-none" />
                        </div>
                        <div className="relative">
                          <label htmlFor="qr-grade-filter" className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                            Kelas
                          </label>
                          <select
                            id="qr-grade-filter"
                            value={qrFilters.gradeId}
                            onChange={(e) => setQrFilters({ ...qrFilters, gradeId: e.target.value })}
                            className="w-full min-h-[40px] px-3 py-2 pr-8 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none appearance-none"
                          >
                            <option value="">Semua Kelas</option>
                            {grades.filter((g) => !qrFilters.jurusanId || g.jurusan_id === qrFilters.jurusanId).map((g) => (
                              <option key={g.id} value={g.id}>{g.name}</option>
                            ))}
                          </select>
                          <ChevronDown className="w-4 h-4 text-gray-500 absolute right-2.5 top-[2.15rem] -translate-y-1/2 pointer-events-none" />
                        </div>
                        <div className="relative">
                          <label htmlFor="qr-day-filter" className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                            Hari
                          </label>
                          <select
                            id="qr-day-filter"
                            value={qrFilters.dayOfWeek}
                            onChange={(e) => setQrFilters({ ...qrFilters, dayOfWeek: e.target.value })}
                            className="w-full min-h-[40px] px-3 py-2 pr-8 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none appearance-none"
                          >
                            <option value="">Semua Hari</option>
                            <option value="Senin">Senin</option>
                            <option value="Selasa">Selasa</option>
                            <option value="Rabu">Rabu</option>
                            <option value="Kamis">Kamis</option>
                            <option value="Jumat">Jumat</option>
                            <option value="Sabtu">Sabtu</option>
                            <option value="Minggu">Minggu</option>
                          </select>
                          <ChevronDown className="w-4 h-4 text-gray-500 absolute right-2.5 top-[2.15rem] -translate-y-1/2 pointer-events-none" />
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="grid gap-3 max-h-96 overflow-y-auto">
                    {gradeSchedules.filter((s) => {
                      const query = qrFilters.search.toLowerCase();
                      const matchesSearch = !query ||
                        (s.grade_name && s.grade_name.toLowerCase().includes(query)) ||
                        (s.subject_name && s.subject_name.toLowerCase().includes(query)) ||
                        (s.teacher_name && s.teacher_name.toLowerCase().includes(query));
                      const gradeJurusanId = grades.find((g) => g.id === s.grade_id)?.jurusan_id;
                      const matchesJurusan = !qrFilters.jurusanId || gradeJurusanId === qrFilters.jurusanId;
                      const matchesGrade = !qrFilters.gradeId || s.grade_id === qrFilters.gradeId;
                      const matchesDay = !qrFilters.dayOfWeek || (s.day_of_week || "").trim().toLowerCase() === qrFilters.dayOfWeek.trim().toLowerCase();
                      return matchesSearch && matchesJurusan && matchesGrade && matchesDay;
                    }).sort((a, b) => a.start_time.localeCompare(b.start_time)).map((s) => (
                      <div key={s.id} className="flex flex-col gap-3 rounded-xl bg-gray-50 p-3 dark:bg-white/5 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <p className="font-medium text-gray-900 dark:text-white">
                            {s.grade_name} - {s.subject_name} - {s.teacher_name}
                          </p>
                          <p className="text-xs text-gray-500 dark:text-gray-400">
                            {s.jurusan_name ? `Jurusan: ${s.jurusan_name}` : ''} | Hari: {s.day_of_week} | {s.start_time}-{s.end_time} | Ruang: {s.room_name || 'TBA'}
                          </p>
                        </div>
                        <button
                          onClick={() => generateQR(s.id)}
                          disabled={generatingId === s.id}
                          className="px-4 py-2 bg-emerald-600 text-white rounded-lg text-sm font-medium hover:bg-emerald-700 transition-colors shadow-emerald-glow disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {generatingId === s.id ? (
                            <span className="flex items-center gap-2">
                              <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>
                              Loading...
                            </span>
                          ) : (
                            'Generate'
                          )}
                        </button>
                      </div>
                    ))}

                    {/* Empty state when filter active */}
                    {gradeSchedules.filter((s) => {
                      const query = qrFilters.search.toLowerCase();
                      const matchesSearch = !query ||
                        (s.grade_name && s.grade_name.toLowerCase().includes(query)) ||
                        (s.subject_name && s.subject_name.toLowerCase().includes(query)) ||
                        (s.teacher_name && s.teacher_name.toLowerCase().includes(query));
                      const gradeJurusanId = grades.find((g) => g.id === s.grade_id)?.jurusan_id;
                      const matchesJurusan = !qrFilters.jurusanId || gradeJurusanId === qrFilters.jurusanId;
                      const matchesGrade = !qrFilters.gradeId || s.grade_id === qrFilters.gradeId;
                      const matchesDay = !qrFilters.dayOfWeek || (s.day_of_week || "").trim().toLowerCase() === qrFilters.dayOfWeek.trim().toLowerCase();
                      return matchesSearch && matchesJurusan && matchesGrade && matchesDay;
                    }).length === 0 && (
                      <p className="rounded-xl bg-gray-50 p-4 text-sm text-gray-600 dark:bg-white/5 dark:text-gray-400">
                        Tidak ada jadwal yang cocok dengan filter yang dipilih.
                      </p>
                    )}

                    {/* QR Token Display - Inline under the generated schedule */}
                    {qrToken && qrRoom && (
                      <div className="glass-card-light p-4 border-emerald-200/50 dark:border-emerald-900/50 bg-emerald-50 dark:bg-emerald-950/20 animate-in slide-in-from-top-2 duration-300">
                        <div className="flex items-start justify-between gap-4">
                          <div className="flex-1 min-w-0">
                            <p className="font-medium text-emerald-800 dark:text-emerald-300 truncate">{qrRoom}</p>
                            <p className="text-xs font-mono break-all bg-gray-100 dark:bg-white/10 p-2 rounded-lg mt-1 text-gray-700 dark:text-gray-300">{qrToken}</p>
                          </div>
                          <div className="flex flex-col gap-2 shrink-0">
                            <button
                              onClick={copyToken}
                              className="px-3 py-1.5 bg-emerald-600 text-white rounded-lg text-sm font-medium hover:bg-emerald-700 transition-colors whitespace-nowrap"
                            >
                              {copied ? '✓ Tersalin!' : 'Salin Token'}
                            </button>
                            <button
                              onClick={() => { setQrToken(""); setQrRoom(""); }}
                              className="px-3 py-1.5 bg-gray-100 dark:bg-white/10 text-gray-700 dark:text-gray-300 rounded-lg text-sm font-medium hover:bg-gray-200 dark:hover:bg-white/20 transition-colors whitespace-nowrap"
                            >
                              Tutup
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
                )}

                {/* Room List with Geofence Customization */}
                {qrPanel === "rooms" && (
                  <div id="qr-room-panel-rooms" className="glass-card-light overflow-hidden">
                  <div className="flex flex-col gap-3 border-b border-gray-100 p-4 dark:border-gray-800 sm:flex-row sm:items-center sm:justify-between sm:p-6">
                    <div>
                      <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Daftar Ruangan</h3>
                      <p className="text-sm text-gray-500 dark:text-gray-400">Kustomisasi radius geofence per ruangan</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAddRoomModal({ open: true, name: "", room_code: "", geofence_radius: 150, geolocation: "" })}
                      className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-stone-900 sm:w-auto"
                    >
                      <MapPin className="h-4 w-4 shrink-0" />
                      Tambah Ruangan
                    </button>
                  </div>
                  <div className="divide-y divide-gray-100 dark:divide-gray-800">
                    {rooms.length === 0 && (
                      <p className="p-4 text-sm text-gray-500 dark:text-gray-400">Belum ada ruangan. Klik tombol "Tambah Ruangan" untuk memulai.</p>
                    )}
                    {rooms.map((r) => (
                      <div key={r.id} className="p-4 hover:bg-gray-50 dark:hover:bg-white/5 transition-colors">
                        <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                          <div className="min-w-0">
                            <p className="break-words font-medium text-gray-900 dark:text-white">{r.name}</p>
                            <p className="text-sm text-gray-600 dark:text-gray-400">Kode: {r.room_code}</p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                            <span className="px-3 py-1 text-xs font-medium bg-emerald-100 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 rounded-full">
                              Radius: {r.geofence_radius || 150}m
                            </span>
                            <button
                              onClick={() => setEditRoomModal({ open: true, id: r.id, name: r.name, room_code: r.room_code, geofence_radius: r.geofence_radius || 150, geolocation: r.geolocation || "" })}
                              className="px-3 py-1 text-xs bg-blue-100 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300 rounded-lg hover:bg-blue-200 dark:hover:bg-blue-950/50 transition-colors"
                            >
                              Edit
                            </button>
                            <button
                              onClick={() => deleteRoom(r.id, r.name)}
                              className="px-3 py-1 text-xs bg-red-100 dark:bg-red-950/30 text-red-700 dark:text-red-300 rounded-lg hover:bg-red-200 dark:hover:bg-red-950/50 transition-colors"
                            >
                              Hapus
                            </button>
                          </div>
                        </div>
                        <div className="grid grid-cols-2 gap-4 text-xs text-gray-500 dark:text-gray-400">
                          <span>Geofence aktif: <span className="font-medium text-emerald-600 dark:text-emerald-400">{r.geofence_radius || 150}m</span></span>
                          <span>Lokasi: {r.geolocation || 'Belum diset'}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
                )}

                {/* Add Room Modal */}
                <Modal
                  isOpen={addRoomModal.open}
                  onClose={() => setAddRoomModal({ open: false, name: "", room_code: "", geofence_radius: 150, geolocation: "" })}
                  title="Tambah Ruangan"
                  size="md"
                >
                  <form onSubmit={addRoom} className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Nama Ruangan</label>
                      <input
                        type="text"
                        placeholder="Contoh: Ruang Komputer 1"
                        value={addRoomModal.name}
                        onChange={(e) => setAddRoomModal({ ...addRoomModal, name: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Kode Ruangan</label>
                      <input
                        type="text"
                        placeholder="Contoh: RK01"
                        value={addRoomModal.room_code}
                        onChange={(e) => setAddRoomModal({ ...addRoomModal, room_code: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Radius Geofence (meter)</label>
                      <input
                        type="number"
                        placeholder="150"
                        value={addRoomModal.geofence_radius}
                        onChange={(e) => setAddRoomModal({ ...addRoomModal, geofence_radius: parseInt(e.target.value) || 150 })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                        min="1"
                        max="1000"
                      />
                    </div>

                    {/* Geolocation with Map Picker */}
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1 flex items-center gap-2">
                        <MapPin className="w-4 h-4 text-emerald-600" />
                        Lokasi Geofence
                      </label>
                      <div className="flex gap-2 mb-2">
                        <input
                          type="text"
                          placeholder="Lat, Lng (klik peta atau ketik manual)"
                          value={addRoomModal.geolocation}
                          onChange={(e) => setAddRoomModal({ ...addRoomModal, geolocation: e.target.value })}
                          className="flex-1 px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setMapMode('add');
                            const [lat, lng] = addRoomModal.geolocation ? addRoomModal.geolocation.split(',').map(Number) : [-6.2088, 106.8456];
                            setTempLocation({ lat, lng });
                            setShowMapPicker(true);
                          }}
                          className="px-4 py-2 bg-emerald-600 text-white rounded-lg text-sm font-medium hover:bg-emerald-700 transition-colors whitespace-nowrap"
                        >
                          Pilih di Peta
                        </button>
                      </div>
                      {addRoomModal.geolocation && (
                        <p className="text-xs text-gray-500 dark:text-gray-400">
                          Koordinat: {addRoomModal.geolocation}
                        </p>
                      )}
                    </div>
                    <div className="flex gap-3 pt-4">
                      <button
                        type="button"
                        onClick={() => setAddRoomModal({ open: false, name: "", room_code: "", geofence_radius: 150, geolocation: "" })}
                        className="flex-1 px-4 py-2 bg-gray-100 dark:bg-white/10 text-gray-700 dark:text-gray-300 rounded-lg font-medium hover:bg-gray-200 dark:hover:bg-white/20 transition-colors"
                      >
                        Batal
                      </button>
                      <button
                        type="submit"
                        disabled={addRoomLoading}
                        className="flex-1 px-4 py-2 bg-emerald-600 text-white rounded-lg font-medium hover:bg-emerald-700 transition-colors disabled:opacity-50"
                      >
                        {addRoomLoading ? "Menyimpan..." : "Simpan Ruangan"}
                      </button>
                    </div>
                  </form>
                </Modal>

                {/* Edit Room Modal */}
                <Modal
                  isOpen={editRoomModal.open}
                  onClose={() => setEditRoomModal({ open: false, id: "", name: "", room_code: "", geofence_radius: 150, geolocation: "" })}
                  title="Edit Ruangan"
                  size="md"
                >
                  <form onSubmit={updateRoom} className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Nama Ruangan</label>
                      <input
                        type="text"
                        placeholder="Contoh: Ruang Komputer 1"
                        value={editRoomModal.name}
                        onChange={(e) => setEditRoomModal({ ...editRoomModal, name: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Kode Ruangan</label>
                      <input
                        type="text"
                        placeholder="Contoh: RK01"
                        value={editRoomModal.room_code}
                        onChange={(e) => setEditRoomModal({ ...editRoomModal, room_code: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Radius Geofence (meter)</label>
                      <input
                        type="number"
                        placeholder="150"
                        value={editRoomModal.geofence_radius}
                        onChange={(e) => setEditRoomModal({ ...editRoomModal, geofence_radius: parseInt(e.target.value) || 150 })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                        min="1"
                        max="1000"
                      />
                    </div>

                    {/* Geolocation with Map Picker */}
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1 flex items-center gap-2">
                        <MapPin className="w-4 h-4 text-emerald-600" />
                        Lokasi Geofence
                      </label>
                      <div className="flex gap-2 mb-2">
                        <input
                          type="text"
                          placeholder="Lat, Lng (klik peta atau ketik manual)"
                          value={editRoomModal.geolocation}
                          onChange={(e) => setEditRoomModal({ ...editRoomModal, geolocation: e.target.value })}
                          className="flex-1 px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setMapMode('edit');
                            const [lat, lng] = editRoomModal.geolocation ? editRoomModal.geolocation.split(',').map(Number) : [-6.2088, 106.8456];
                            setTempLocation({ lat, lng });
                            setShowMapPicker(true);
                          }}
                          className="px-4 py-2 bg-emerald-600 text-white rounded-lg text-sm font-medium hover:bg-emerald-700 transition-colors whitespace-nowrap"
                        >
                          Pilih di Peta
                        </button>
                      </div>
                      {editRoomModal.geolocation && (
                        <p className="text-xs text-gray-500 dark:text-gray-400">
                          Koordinat: {editRoomModal.geolocation}
                        </p>
                      )}
                    </div>
                    <div className="flex gap-3 pt-4">
                      <button
                        type="button"
                        onClick={() => setEditRoomModal({ open: false, id: "", name: "", room_code: "", geofence_radius: 150, geolocation: "" })}
                        className="flex-1 px-4 py-2 bg-gray-100 dark:bg-white/10 text-gray-700 dark:text-gray-300 rounded-lg font-medium hover:bg-gray-200 dark:hover:bg-white/20 transition-colors"
                      >
                        Batal
                      </button>
                      <button
                        type="submit"
                        className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg font-medium hover:bg-blue-700 transition-colors"
                      >
                        Simpan Perubahan
                      </button>
                    </div>
                  </form>
                </Modal>
              </div>
            )}

            {tab === "izin" && (
              <div className="glass-card-light overflow-hidden animate-in slide-in-from-bottom-4 duration-500">
                <div className="divide-y divide-gray-100 dark:divide-gray-800">
                  {leaves.length === 0 && (
                    <p className="p-4 text-sm text-gray-500 dark:text-gray-400">Tidak ada pengajuan izin.</p>
                  )}
                  {leaves.map((l) => (
                    <div key={l.id} className="p-4 hover:bg-gray-50 dark:hover:bg-white/5 transition-colors">
                      <div className="flex items-start justify-between mb-2">
                        <div className="min-w-0 flex-1">
                          <span className="font-medium text-gray-900 dark:text-white block truncate">{l.teacher_name || "Guru"}</span>
                          <div className="flex flex-wrap gap-x-3 gap-y-1 mt-0.5">
                            <span className="text-xs text-gray-500 dark:text-gray-400">{l.teacher_email}</span>
                            <span className="text-xs text-gray-500 dark:text-gray-400">NIP: {l.teacher_nip || "-"}</span>
                          </div>
                        </div>
                        <span
                          className={`px-2 py-1 text-xs rounded-full font-medium ${
                            l.status === "pending"
                              ? "bg-amber-50 text-amber-700 dark:bg-amber-950/30 dark:text-amber-300"
                              : l.status === "approved"
                                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300"
                                : "bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-300"
                          }`}
                        >
                          {l.status === "pending" ? "Menunggu" : l.status === "approved" ? "Disetujui" : "Ditolak"}
                        </span>
                      </div>
                      <p className="text-sm text-gray-600 dark:text-gray-400 mb-1">{l.start_date} sampai {l.end_date}</p>
                      <p className="text-sm text-gray-500 dark:text-gray-400 mb-2">{l.reason}</p>
                      {l.status === "pending" && (
                        <div className="flex gap-2">
                          <button
                            onClick={() => decideLeave(l.id, true)}
                            className="px-3 py-1 bg-emerald-600 text-white rounded-lg text-sm font-medium hover:bg-emerald-700 transition-colors shadow-emerald-btn"
                          >
                            Setujui
                          </button>
                          <button
                            onClick={() => decideLeave(l.id, false)}
                            className="px-3 py-1 bg-red-100 dark:bg-red-950/30 text-red-700 dark:text-red-300 rounded-lg text-sm font-medium hover:bg-red-200 dark:hover:bg-red-950/50 transition-colors"
                          >
                            Tolak
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {tab === "mapel" && (
              <div className="space-y-4 animate-in slide-in-from-bottom-4 duration-500 motion-reduce:animate-none">
                {/* Tombol Tambah Mata Pelajaran */}
                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => setShowAddSubjectModal(true)}
                    className="btn-primary flex items-center gap-2 px-4 py-2.5 text-sm font-medium"
                  >
                    <BookOpen className="w-4 h-4" />
                    Tambah Mata Pelajaran
                  </button>
                </div>

                {/* Search & Filter */}
                <div className="glass-card-light p-3 sm:p-4">
                  <div className="space-y-3">
                    <div className="relative">
                      <label htmlFor="subject-search" className="sr-only">Cari mata pelajaran</label>
                      <input
                        id="subject-search"
                        type="search"
                        value={subjectSearch}
                        onChange={(e) => setSubjectSearch(e.target.value)}
                        placeholder="Cari nama, kode, atau deskripsi mapel..."
                        className="w-full min-h-[44px] px-4 pl-10 pr-10 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 dark:focus-visible:outline-emerald-400"
                      />
                      <svg className="w-4 h-4 text-gray-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                      </svg>
                      {subjectSearch && (
                        <button
                          type="button"
                          onClick={() => setSubjectSearch("")}
                          aria-label="Hapus pencarian"
                          className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-gray-500 hover:text-gray-800 dark:hover:text-white rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                      <label htmlFor="subject-jurusan-filter" className="text-sm font-medium text-gray-700 dark:text-gray-300 whitespace-nowrap">
                        Filter Jurusan
                      </label>
                      <div className="relative flex-1 min-w-0">
                        <select
                          id="subject-jurusan-filter"
                          value={subjectJurusanFilter}
                          onChange={(e) => setSubjectJurusanFilter(e.target.value)}
                          className="w-full min-h-[44px] px-3 py-2 pr-8 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 dark:focus-visible:outline-emerald-400 appearance-none"
                        >
                          <option value="">Semua Jurusan</option>
                          {jurusanList.map((j) => (
                            <option key={j.id} value={j.id}>{j.name} ({j.code})</option>
                          ))}
                        </select>
                        <ChevronDown className="w-4 h-4 text-gray-500 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      </div>
                      {(subjectJurusanFilter || subjectSearch) && (
                        <button
                          type="button"
                          onClick={() => {
                            setSubjectJurusanFilter("");
                            setSubjectSearch("");
                          }}
                          className="w-full sm:w-auto min-h-[44px] px-3 text-sm text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/30 rounded-lg transition-colors flex items-center justify-center gap-1.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700"
                          aria-label="Reset pencarian dan filter"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>Reset</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Daftar Mata Pelajaran */}
                <div className="glass-card-light overflow-hidden">
                  <div className="p-6 border-b border-gray-100 dark:border-gray-800">
                    <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Daftar Mata Pelajaran</h3>
                  </div>
                  <div className="divide-y divide-gray-100 dark:divide-gray-800">
                    {filteredSubjects.length === 0 && (
                      <p className="p-4 text-sm text-gray-500 dark:text-gray-400">
                        {subjectJurusanFilter ? "Tidak ada mata pelajaran yang sesuai filter." : "Belum ada mata pelajaran."}
                      </p>
                    )}
                    {filteredSubjects.map((s) => {
                      // Keep class and teacher details scoped to the selected major.
                      const subjectSchedules = gradeSchedules.filter((gs) => gs.subject_id === s.id);
                      const relatedSchedules = subjectJurusanFilter
                        ? subjectSchedules.filter((schedule) => {
                            const gradeJurusanId = grades.find((grade) => grade.id === schedule.grade_id)?.jurusan_id;
                            return gradeJurusanId
                              ? gradeJurusanId === subjectJurusanFilter
                              : Boolean(schedule.jurusan_name && schedule.jurusan_name === jurusanList.find((j) => j.id === subjectJurusanFilter)?.name);
                          })
                        : subjectSchedules;
                      const uniqueClasses = Array.from(new Set(relatedSchedules.map(gs => gs.grade_name))).filter(Boolean);
                      const uniqueTeachers = Array.from(new Set(relatedSchedules.map(gs => gs.teacher_name))).filter(Boolean);

                      return (
                        <div key={s.id} className="p-4 hover:bg-gray-50 dark:hover:bg-white/5 transition-colors">
                          <div className="flex items-center justify-between mb-2">
                            <div>
                              <p className="font-medium text-gray-900 dark:text-white">{s.name}</p>
                              <p className="text-sm text-gray-600 dark:text-gray-400">
                                {s.code} {s.description && `• ${s.description}`}
                              </p>
                            </div>
                            <button
                              onClick={() => deleteSubject(s.id, s.name)}
                              className="px-3 py-1 text-sm bg-red-100 dark:bg-red-950/30 text-red-700 dark:text-red-300 rounded-lg hover:bg-red-200 dark:hover:bg-red-950/50 transition-colors"
                            >
                              Hapus
                            </button>
                          </div>

                          {/* Enhanced info display */}
                          <div className="mt-3 space-y-2">
                            {s.jurusan_id && (
                              <div className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                                <GraduationCap className="w-3 h-3" />
                                <span>Jurusan: {jurusanList.find(j => j.id === s.jurusan_id)?.name || 'N/A'}</span>
                              </div>
                            )}
                            {uniqueClasses.length > 0 && (
                              <div className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                                <BookOpen className="w-3 h-3" />
                                <span>Kelas: {uniqueClasses.join(', ')}</span>
                              </div>
                            )}
                            {uniqueTeachers.length > 0 && (
                              <div className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                                <Users className="w-3 h-3" />
                                <span>Guru: {uniqueTeachers.join(', ')}</span>
                              </div>
                            )}
                            {uniqueClasses.length === 0 && uniqueTeachers.length === 0 && (
                              <p className="text-xs text-gray-400 dark:text-gray-500 italic">
                                Belum dijadwalkan - Tambahkan ke jadwal kelas untuk menampilkan info lengkap
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {tab === "kelas" && (
              <div className="space-y-4 animate-in slide-in-from-bottom-4 duration-500 motion-reduce:animate-none">
                {/* Tombol Tambah Kelas */}
                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => setShowAddGradeModal(true)}
                    className="btn-primary flex items-center gap-2 px-4 py-2.5 text-sm font-medium"
                  >
                    <GraduationCap className="w-4 h-4" />
                    Tambah Kelas
                  </button>
                </div>

                {/* Filter Jurusan */}
                {jurusanList.length > 0 && (
                  <div className="glass-card-light p-3 sm:p-4">
                    <div className="space-y-2.5">
                      <div className="flex items-center gap-2">
                        <label htmlFor="grade-jurusan-filter" className="text-sm font-medium text-gray-700 dark:text-gray-300 whitespace-nowrap">
                          Filter:
                        </label>
                        <div className="relative flex-1">
                          <select
                            id="grade-jurusan-filter"
                            value={gradeJurusanFilter}
                            onChange={(e) => setGradeJurusanFilter(e.target.value)}
                            className="w-full min-h-[40px] px-3 py-2 pr-8 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none appearance-none"
                          >
                            <option value="">Semua Jurusan</option>
                            {jurusanList.map((j) => (
                              <option key={j.id} value={j.id}>{j.name} ({j.code})</option>
                            ))}
                          </select>
                          <ChevronDown className="w-4 h-4 text-gray-500 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        </div>
                      </div>
                      {gradeJurusanFilter && (
                        <button
                          type="button"
                          onClick={() => setGradeJurusanFilter("")}
                          className="w-full min-h-[38px] px-3 text-sm text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/30 rounded-lg transition-colors flex items-center justify-center gap-1.5"
                          aria-label="Hapus filter"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>Reset Filter</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Daftar Kelas */}
                <div className="glass-card-light overflow-hidden">
                  <div className="p-6 border-b border-gray-100 dark:border-gray-800">
                    <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Daftar Kelas</h3>
                  </div>
                  <div className="divide-y divide-gray-100 dark:divide-gray-800">
                    {grades.filter((g) => !gradeJurusanFilter || g.jurusan_id === gradeJurusanFilter).length === 0 && (
                      <p className="p-4 text-sm text-gray-500 dark:text-gray-400">
                        {gradeJurusanFilter ? "Tidak ada kelas untuk jurusan yang dipilih." : "Belum ada kelas."}
                      </p>
                    )}
                    {grades.filter((g) => !gradeJurusanFilter || g.jurusan_id === gradeJurusanFilter).map((g) => {
                      // Get jurusan name from multiple sources
                      const jurusanName = g.jurusan_name ||
                                         (g.jurusan_id ? jurusanList.find(j => j.id === g.jurusan_id)?.name : null) ||
                                         'N/A';

                      // Get related schedules info
                      const relatedSchedules = gradeSchedules.filter(gs => gs.grade_id === g.id);
                      const uniqueSubjects = Array.from(new Set(relatedSchedules.map(gs => gs.subject_name))).filter(Boolean);
                      const uniqueTeachers = Array.from(new Set(relatedSchedules.map(gs => gs.teacher_name))).filter(Boolean);

                      return (
                        <div key={g.id} className="p-4 hover:bg-gray-50 dark:hover:bg-white/5 transition-colors">
                          <div className="flex items-center justify-between mb-2">
                            <div>
                              <p className="font-medium text-gray-900 dark:text-white">{g.name}</p>
                              <p className="text-sm text-gray-600 dark:text-gray-400">
                                Tingkat {g.grade_level}
                              </p>
                            </div>
                            <button
                              onClick={() => deleteGrade(g.id, g.name)}
                              className="px-3 py-1 text-sm bg-red-100 dark:bg-red-950/30 text-red-700 dark:text-red-300 rounded-lg hover:bg-red-200 dark:hover:bg-red-950/50 transition-colors"
                            >
                              Hapus
                            </button>
                          </div>

                          {/* Enhanced info display */}
                          <div className="mt-2 space-y-2">
                            <div className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                              <GraduationCap className="w-3 h-3" />
                              <span>Jurusan: {jurusanName}</span>
                            </div>
                            {uniqueSubjects.length > 0 && (
                              <div className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                                <BookOpen className="w-3 h-3" />
                                <span>Mapel: {uniqueSubjects.join(', ')}</span>
                              </div>
                            )}
                            {uniqueTeachers.length > 0 && (
                              <div className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                                <Users className="w-3 h-3" />
                                <span>Guru: {uniqueTeachers.join(', ')}</span>
                              </div>
                            )}
                            {uniqueSubjects.length === 0 && uniqueTeachers.length === 0 && (
                              <p className="text-xs text-gray-400 dark:text-gray-500 italic">
                                Belum ada jadwal - Tambahkan ke jadwal kelas untuk menampilkan info lengkap
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {tab === "jurusan" && (
              <div className="space-y-4 animate-in slide-in-from-bottom-4 duration-500 motion-reduce:animate-none">
                {/* Tombol Tambah Jurusan */}
                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => setShowAddJurusanModal(true)}
                    className="btn-primary flex items-center gap-2 px-4 py-2.5 text-sm font-medium"
                  >
                    <Briefcase className="w-4 h-4" />
                    Tambah Jurusan
                  </button>
                </div>

                {/* Daftar Jurusan */}
                <div className="glass-card-light overflow-hidden">
                  <div className="p-6 border-b border-gray-100 dark:border-gray-800">
                    <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Daftar Jurusan</h3>
                  </div>
                  <div className="divide-y divide-gray-100 dark:divide-gray-800">
                    {jurusanList.length === 0 && (
                      <p className="p-4 text-sm text-gray-500 dark:text-gray-400">Belum ada jurusan.</p>
                    )}
                    {jurusanList.map((j) => (
                      <div key={j.id} className="p-4 flex items-center justify-between hover:bg-gray-50 dark:hover:bg-white/5 transition-colors">
                        <div>
                          <p className="font-medium text-gray-900 dark:text-white">{j.name}</p>
                          <p className="text-sm text-gray-600 dark:text-gray-400">{j.code} {j.description && `• ${j.description}`}</p>
                        </div>
                        <button
                          onClick={() => deleteJurusan(j.id, j.name)}
                          className="px-3 py-1 text-sm bg-red-100 dark:bg-red-950/30 text-red-700 dark:text-red-300 rounded-lg hover:bg-red-200 dark:hover:bg-red-950/50 transition-colors"
                        >
                          Hapus
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Map Picker Modal - rendered at top level for all tabs */}
            <Modal
              isOpen={showMapPicker && tempLocation !== null}
              onClose={() => setShowMapPicker(false)}
              title="Pilih Lokasi Geofence"
              size="xl"
            >
              <MapPicker
                initialLat={tempLocation?.lat ?? -6.2088}
                initialLng={tempLocation?.lng ?? 106.8456}
                radius={mapMode === 'add' ? addRoomModal.geofence_radius : editRoomModal.geofence_radius}
                onLocationSelect={(lat, lng) => {
                  const locationStr = `${lat}, ${lng}`;
                  if (mapMode === 'add') {
                    setAddRoomModal({ ...addRoomModal, geolocation: locationStr });
                  } else {
                    setEditRoomModal({ ...editRoomModal, geolocation: locationStr });
                  }
                  setTempLocation({ lat, lng });
                }}
              />
              <div className="flex gap-3 mt-4">
                <button
                  type="button"
                  onClick={() => setShowMapPicker(false)}
                  className="flex-1 px-4 py-2 bg-gray-100 dark:bg-white/10 text-gray-700 dark:text-gray-300 rounded-lg font-medium hover:bg-gray-200 dark:hover:bg-white/20 transition-colors"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={() => setShowMapPicker(false)}
                  className="flex-1 px-4 py-2 bg-emerald-600 text-white rounded-lg font-medium hover:bg-emerald-700 transition-colors"
                >
                  Gunakan Lokasi Ini
                </button>
              </div>
            </Modal>

            {tab === "jadwal" && (
              <div className="space-y-4 animate-in slide-in-from-bottom-4 duration-500 motion-reduce:animate-none">
                {/* Tombol Tambah Jadwal */}
                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => setShowAddScheduleModal(true)}
                    className="btn-primary flex items-center gap-2 px-4 py-2.5 text-sm font-medium"
                  >
                    <CalendarDays className="w-4 h-4" />
                    Tambah Jadwal
                  </button>
                </div>
                {/* Search & Filter */}
                <div className="glass-card-light p-3 sm:p-4">
                  <div className="space-y-3">
                    {/* Search Bar */}
                    <div className="relative">
                      <input
                        type="text"
                        placeholder="Cari kelas, mapel, atau guru..."
                        value={scheduleFilters.search}
                        onChange={(e) => setScheduleFilters({ ...scheduleFilters, search: e.target.value })}
                        className="w-full min-h-[40px] px-4 py-2 pl-10 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                      />
                      <svg className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                      </svg>
                    </div>
                    {/* Filter Dropdowns */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div className="relative">
                        <label htmlFor="schedule-jurusan-filter" className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                          Jurusan
                        </label>
                        <select
                          id="schedule-jurusan-filter"
                          value={scheduleFilters.jurusanId}
                          onChange={(e) => setScheduleFilters({ ...scheduleFilters, jurusanId: e.target.value })}
                          className="w-full min-h-[40px] px-3 py-2 pr-8 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none appearance-none"
                        >
                          <option value="">Semua Jurusan</option>
                          {jurusanList.map((j) => (
                            <option key={j.id} value={j.id}>{j.name} ({j.code})</option>
                          ))}
                        </select>
                        <ChevronDown className="w-4 h-4 text-gray-500 absolute right-2.5 top-[2.15rem] -translate-y-1/2 pointer-events-none" />
                      </div>
                      <div className="relative">
                        <label htmlFor="schedule-grade-filter" className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                          Kelas
                        </label>
                        <select
                          id="schedule-grade-filter"
                          value={scheduleFilters.gradeId}
                          onChange={(e) => setScheduleFilters({ ...scheduleFilters, gradeId: e.target.value })}
                          className="w-full min-h-[40px] px-3 py-2 pr-8 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none appearance-none"
                        >
                          <option value="">Semua Kelas</option>
                          {grades.filter((g) => !scheduleFilters.jurusanId || g.jurusan_id === scheduleFilters.jurusanId).map((g) => (
                            <option key={g.id} value={g.id}>{g.name}</option>
                          ))}
                        </select>
                        <ChevronDown className="w-4 h-4 text-gray-500 absolute right-2.5 top-[2.15rem] -translate-y-1/2 pointer-events-none" />
                      </div>
                      <div className="relative">
                        <label htmlFor="schedule-day-filter" className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                          Hari
                        </label>
                        <select
                          id="schedule-day-filter"
                          value={scheduleFilters.dayOfWeek}
                          onChange={(e) => setScheduleFilters({ ...scheduleFilters, dayOfWeek: e.target.value })}
                          className="w-full min-h-[40px] px-3 py-2 pr-8 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none appearance-none"
                        >
                          <option value="">Semua Hari</option>
                          <option value="Senin">Senin</option>
                          <option value="Selasa">Selasa</option>
                          <option value="Rabu">Rabu</option>
                          <option value="Kamis">Kamis</option>
                          <option value="Jumat">Jumat</option>
                          <option value="Sabtu">Sabtu</option>
                          <option value="Minggu">Minggu</option>
                        </select>
                        <ChevronDown className="w-4 h-4 text-gray-500 absolute right-2.5 top-[2.15rem] -translate-y-1/2 pointer-events-none" />
                      </div>
                    </div>
                    {/* Reset Button */}
                    {(scheduleFilters.search || scheduleFilters.jurusanId || scheduleFilters.gradeId || scheduleFilters.dayOfWeek) && (
                      <button
                        type="button"
                        onClick={() => setScheduleFilters({ search: "", gradeId: "", jurusanId: "", dayOfWeek: "" })}
                        className="w-full sm:w-auto min-h-[38px] px-3 text-sm text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/30 rounded-lg transition-colors flex items-center justify-center gap-1.5"
                        aria-label="Hapus filter"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>Reset Filter</span>
                      </button>
                    )}
                  </div>
                </div>
                {/* Daftar Jadwal Kelas */}
                <div className="glass-card-light overflow-hidden">
                  <div className="p-6 border-b border-gray-100 dark:border-gray-800">
                    <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Daftar Jadwal Kelas</h3>
                  </div>
                  <div className="divide-y divide-gray-100 dark:divide-gray-800">
                    {gradeSchedules.filter((s) => {
                      const query = scheduleFilters.search.toLowerCase();
                      const matchesSearch = !query ||
                        (s.grade_name && s.grade_name.toLowerCase().includes(query)) ||
                        (s.subject_name && s.subject_name.toLowerCase().includes(query)) ||
                        (s.teacher_name && s.teacher_name.toLowerCase().includes(query));
                      const gradeJurusanId = grades.find((g) => g.id === s.grade_id)?.jurusan_id;
                      const matchesJurusan = !scheduleFilters.jurusanId || gradeJurusanId === scheduleFilters.jurusanId;
                      const matchesGrade = !scheduleFilters.gradeId || s.grade_id === scheduleFilters.gradeId;
                      const matchesDay = !scheduleFilters.dayOfWeek || (s.day_of_week || "").trim().toLowerCase() === scheduleFilters.dayOfWeek.trim().toLowerCase();
                      return matchesSearch && matchesJurusan && matchesGrade && matchesDay;
                    }).length === 0 && (
                      <p className="p-4 text-sm text-gray-500 dark:text-gray-400">
                        {scheduleFilters.search || scheduleFilters.jurusanId || scheduleFilters.gradeId || scheduleFilters.dayOfWeek
                          ? "Tidak ada jadwal yang sesuai filter."
                          : "Belum ada jadwal kelas."}
                      </p>
                    )}
                    {gradeSchedules.filter((s) => {
                      const query = scheduleFilters.search.toLowerCase();
                      const matchesSearch = !query ||
                        (s.grade_name && s.grade_name.toLowerCase().includes(query)) ||
                        (s.subject_name && s.subject_name.toLowerCase().includes(query)) ||
                        (s.teacher_name && s.teacher_name.toLowerCase().includes(query));
                      const gradeJurusanId = grades.find((g) => g.id === s.grade_id)?.jurusan_id;
                      const matchesJurusan = !scheduleFilters.jurusanId || gradeJurusanId === scheduleFilters.jurusanId;
                      const matchesGrade = !scheduleFilters.gradeId || s.grade_id === scheduleFilters.gradeId;
                      const matchesDay = !scheduleFilters.dayOfWeek || (s.day_of_week || "").trim().toLowerCase() === scheduleFilters.dayOfWeek.trim().toLowerCase();
                      return matchesSearch && matchesJurusan && matchesGrade && matchesDay;
                    }).sort((a, b) => a.start_time.localeCompare(b.start_time)).map((s) => (
                      <div key={s.id} className="p-4 hover:bg-gray-50 dark:hover:bg-white/5 transition-colors">
                        <div className="flex items-center justify-between mb-2">
                          <p className="font-medium text-gray-900 dark:text-white">
                            {s.grade_name || "Kelas"} • {s.subject_name || "Mapel"}
                          </p>
                          <button
                            onClick={() => deleteSchedule(s.id)}
                            className="px-3 py-1 text-sm bg-red-100 dark:bg-red-950/30 text-red-700 dark:text-red-300 rounded-lg hover:bg-red-200 dark:hover:bg-red-950/50 transition-colors"
                          >
                            Hapus
                          </button>
                        </div>
                        <p className="text-sm text-gray-600 dark:text-gray-400">
                          {s.day_of_week} • {s.start_time} sampai {s.end_time}
                        </p>
                        <p className="text-xs text-gray-500 dark:text-gray-400">Guru: {s.teacher_name || "N/A"}</p>
                        {s.room_name && (
                          <p className="text-xs text-gray-500 dark:text-gray-400">
                            Ruangan: {s.room_name} {s.room_code && `(${s.room_code})`}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {tab === "laporan" && (
              <div className="space-y-4 animate-in slide-in-from-bottom-4 duration-500 motion-reduce:animate-none">
                {/* Filter Controls */}
                <div className="glass-card-light p-4 sm:p-6">
                  <div className="flex items-center gap-2 mb-4">
                    <Filter aria-hidden="true" className="w-5 h-5 text-emerald-700 dark:text-emerald-400" />
                    <h3 className="font-semibold text-gray-900 dark:text-white">Filter History</h3>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
                    <label className="min-w-0 space-y-1.5" htmlFor="history-period">
                      <span className="block text-sm font-medium text-gray-700 dark:text-gray-300">Periode</span>
                      <select
                        id="history-period"
                        value={historyFilters.filterType}
                        onChange={(e) => updateHistoryFilters({ filterType: e.target.value as HistoryFilterType })}
                        className={historySelectClass}
                      >
                        <option value="day">Harian</option>
                        <option value="week">Mingguan</option>
                        <option value="month">Bulanan</option>
                        <option value="year">Tahunan</option>
                      </select>
                    </label>
                    <label className="min-w-0 space-y-1.5" htmlFor="history-year">
                      <span className="block text-sm font-medium text-gray-700 dark:text-gray-300">Tahun</span>
                      <select
                        id="history-year"
                        value={historyFilters.year}
                        onChange={(e) => updateHistoryFilters({ year: Number(e.target.value) })}
                        className={historySelectClass}
                      >
                        {historyYears.map((year) => <option key={year} value={year}>{year}</option>)}
                      </select>
                    </label>
                    {historyFilters.filterType !== "year" && (
                      <label className="min-w-0 space-y-1.5" htmlFor="history-month">
                        <span className="block text-sm font-medium text-gray-700 dark:text-gray-300">Bulan</span>
                        <select
                          id="history-month"
                          value={historyFilters.month}
                          onChange={(e) => updateHistoryFilters({ month: Number(e.target.value) })}
                          className={historySelectClass}
                        >
                          {["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"].map((month, index) => (
                            <option key={index + 1} value={index + 1}>{month}</option>
                          ))}
                        </select>
                      </label>
                    )}
                    {historyFilters.filterType === "day" && (
                      <label className="min-w-0 space-y-1.5" htmlFor="history-day">
                        <span className="block text-sm font-medium text-gray-700 dark:text-gray-300">Tanggal</span>
                        <select
                          id="history-day"
                          value={historyFilters.day}
                          onChange={(e) => updateHistoryFilters({ day: Number(e.target.value) })}
                          className={historySelectClass}
                        >
                          {Array.from({ length: historyMonthDays }, (_, index) => index + 1).map((day) => (
                            <option key={day} value={day}>{day}</option>
                          ))}
                        </select>
                      </label>
                    )}
                    {historyFilters.filterType === "week" && (
                      <label className="min-w-0 space-y-1.5" htmlFor="history-week">
                        <span className="block text-sm font-medium text-gray-700 dark:text-gray-300">Minggu dalam bulan</span>
                        <select
                          id="history-week"
                          value={historyFilters.week}
                          onChange={(e) => updateHistoryFilters({ week: Number(e.target.value) })}
                          className={historySelectClass}
                        >
                          {Array.from({ length: Math.ceil(historyMonthDays / 7) }, (_, index) => index + 1).map((week) => (
                            <option key={week} value={week}>Minggu ke-{week} ({(week - 1) * 7 + 1}–{Math.min(week * 7, historyMonthDays)})</option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label className="min-w-0 space-y-1.5" htmlFor="history-teacher">
                      <span className="block text-sm font-medium text-gray-700 dark:text-gray-300">Guru</span>
                      <select
                        id="history-teacher"
                        value={historyFilters.teacherId}
                        onChange={(e) => updateHistoryFilters({ teacherId: e.target.value })}
                        className={historySelectClass}
                      >
                        <option value="">Semua Guru</option>
                        {teachers.map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.name}</option>)}
                      </select>
                    </label>
                    <label className="min-w-0 space-y-1.5" htmlFor="history-jurusan">
                      <span className="block text-sm font-medium text-gray-700 dark:text-gray-300">Jurusan</span>
                      <select
                        id="history-jurusan"
                        value={historyFilters.jurusanId}
                        onChange={(e) => {
                          const jurusanId = e.target.value;
                          setHistoryFilters((previous) => changeHistoryJurusan(previous, jurusanId, grades, subjects));
                        }}
                        className={historySelectClass}
                      >
                        <option value="">Semua Jurusan</option>
                        {jurusanList.map((jurusan) => <option key={jurusan.id} value={jurusan.id}>{jurusan.name}</option>)}
                      </select>
                    </label>
                    <label className="min-w-0 space-y-1.5" htmlFor="history-grade">
                      <span className="block text-sm font-medium text-gray-700 dark:text-gray-300">Kelas</span>
                      <select
                        id="history-grade"
                        value={historyFilters.gradeId}
                        onChange={(e) => updateHistoryFilters({ gradeId: e.target.value })}
                        className={historySelectClass}
                      >
                        <option value="">Semua Kelas</option>
                        {historyGrades.map((grade) => <option key={grade.id} value={grade.id}>{grade.name}</option>)}
                      </select>
                    </label>
                    <label className="min-w-0 space-y-1.5" htmlFor="history-subject">
                      <span className="block text-sm font-medium text-gray-700 dark:text-gray-300">Mata Pelajaran</span>
                      <select
                        id="history-subject"
                        value={historyFilters.subjectId}
                        onChange={(e) => updateHistoryFilters({ subjectId: e.target.value })}
                        className={historySelectClass}
                      >
                        <option value="">Semua Mata Pelajaran</option>
                        {historySubjects.map((subject) => <option key={subject.id} value={subject.id}>{subject.name}</option>)}
                      </select>
                    </label>
                  </div>
                  <div className="flex flex-wrap gap-2 mt-4">
                    <button
                      onClick={() => exportHistory("csv")}
                      disabled={exportingHistory !== null || historyLoading || !!historyError || !historyData}
                      className={historyExportClass}
                    >
                      {exportingHistory === "csv" ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin motion-reduce:animate-none" /> : <FileOutput aria-hidden="true" className="w-4 h-4" />}
                      CSV
                    </button>
                    <button
                      onClick={() => exportHistory("excel")}
                      disabled={exportingHistory !== null || historyLoading || !!historyError || !historyData}
                      className={historyExportClass}
                    >
                      {exportingHistory === "excel" ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin motion-reduce:animate-none" /> : <FileSpreadsheet aria-hidden="true" className="w-4 h-4" />}
                      Excel
                    </button>
                    <button
                      onClick={() => exportHistory("pdf")}
                      disabled={exportingHistory !== null || historyLoading || !!historyError || !historyData}
                      className={historyExportClass}
                    >
                      {exportingHistory === "pdf" ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin motion-reduce:animate-none" /> : <FileText aria-hidden="true" className="w-4 h-4" />}
                      PDF
                    </button>
                  </div>
                  {exportingHistory && <p role="status" className="mt-3 text-sm text-gray-700 dark:text-gray-300">Menyiapkan file {exportingHistory === "excel" ? "Excel" : exportingHistory.toUpperCase()}...</p>}
                  {historyExportError?.query === historyQuery && (
                    <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{historyExportError.message}</p>
                  )}
                </div>

                {/* Summary Stats */}
                {historyData && historyData.summary && (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    {[
                      { label: "Total Absensi", value: historyData.summary.total, color: "bg-emerald-500" },
                      { label: "Tepat Waktu", value: historyData.summary.on_time, color: "bg-green-500" },
                      { label: "Terlambat", value: historyData.summary.late, color: "bg-amber-500" },
                      { label: "Rate Kehadiran", value: `${historyData.summary.attendance_rate}%`, color: "bg-blue-500" },
                    ].map((stat) => (
                      <div key={stat.label} className="glass-card-light p-4">
                        <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">{stat.label}</p>
                        <div className="flex items-center gap-3">
                          <div className={`w-2 h-2 rounded-full ${stat.color}`} />
                          <p className="text-2xl font-bold text-gray-900 dark:text-white">{stat.value}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                                <div className="glass-card-light min-w-0">
                  <div className="p-4 sm:p-6 border-b border-gray-100 dark:border-gray-800">
                    <h3 className="font-semibold text-gray-900 dark:text-white">Detail per Absensi</h3>
                    <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">Setiap baris adalah satu presensi. Jam jadwal dan waktu scan ditampilkan dalam WIB.</p>
                  </div>
                  {historyLoading ? (
                    <div role="status" className="p-8 text-center">
                      <Loader2 aria-hidden="true" className="w-8 h-8 animate-spin motion-reduce:animate-none mx-auto text-emerald-700 dark:text-emerald-400" />
                      <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">Memuat detail sesi absensi...</p>
                    </div>
                  ) : historyError ? (
                    <div className="p-6 sm:p-8 text-center">
                      <p role="alert" className="text-sm text-red-700 dark:text-red-300">{historyError}</p>
                      <button onClick={() => setHistoryRetry((previous) => previous + 1)} className={`${historyExportClass} mx-auto mt-4`}>Coba lagi</button>
                    </div>
                  ) : !historyData?.sessions.length ? (
                    <div role="status" className="p-8 text-center text-sm text-gray-600 dark:text-gray-300">
                      Tidak ada data sesi absensi untuk periode dan kategori yang dipilih.
                    </div>
                  ) : (
                    <div className="overflow-x-auto rounded-b-2xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700 dark:focus-visible:outline-emerald-400" role="region" aria-label="Tabel detail sesi absensi" tabIndex={0}>
                      <table className="w-full min-w-[1200px]">
                        <caption className="sr-only">Detail sesi absensi per guru dengan waktu, mapel, kelas, dan jurusan.</caption>
                        <thead className="bg-gray-50 dark:bg-white/5">
                          <tr>
                            <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-gray-600 dark:text-gray-300 uppercase">Tanggal</th>
                            <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-gray-600 dark:text-gray-300 uppercase">Waktu Scan</th>
                            <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-gray-600 dark:text-gray-300 uppercase">Jadwal</th>
                            <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-gray-600 dark:text-gray-300 uppercase">Guru</th>
                            <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-gray-600 dark:text-gray-300 uppercase">NIP</th>
                            <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-gray-600 dark:text-gray-300 uppercase">Jurusan</th>
                            <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-gray-600 dark:text-gray-300 uppercase">Kelas</th>
                            <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-gray-600 dark:text-gray-300 uppercase">Mata Pelajaran</th>
                            <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-gray-600 dark:text-gray-300 uppercase">Ruangan</th>
                            <th scope="col" className="px-4 py-3 text-center text-xs font-medium text-gray-600 dark:text-gray-300 uppercase">Status</th>
                            <th scope="col" className="px-4 py-3 text-center text-xs font-medium text-gray-600 dark:text-gray-300 uppercase">Keterlambatan</th>
                            <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-gray-600 dark:text-gray-300 uppercase">Waktu Keluar</th>
                            <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-gray-600 dark:text-gray-300 uppercase">Durasi Mengajar</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                          {historyData.sessions.map((session, idx) => (
                            <tr key={`${session.date}-${session.teacher_id}-${session.subject_id}-${idx}`} className="hover:bg-gray-50 dark:hover:bg-white/5 transition-colors">
                              <td className="px-4 py-3 text-sm text-gray-900 dark:text-white">
                                {new Date(`${session.date}T00:00:00`).toLocaleDateString("id-ID", { weekday: "short", day: "numeric", month: "short", year: "numeric" })}
                              </td>
                              <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-300 font-mono">{session.time}</td>
                              <td className="px-4 py-3 text-sm text-gray-700 dark:text-gray-200 font-medium">
                                {session.start_time && session.end_time ? `${session.start_time}–${session.end_time}` : "-"}
                              </td>
                              <td className="px-4 py-3 text-sm text-gray-900 dark:text-white">{session.teacher_name}</td>
                              <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-300">{session.nip || "-"}</td>
                              <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-300">{session.jurusan_name || jurusanList.find((j) => j.id === session.jurusan_id)?.name || "-"}</td>
                              <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-300">{session.grade_name || grades.find((g) => g.id === session.grade_id)?.name || "-"}</td>
                              <td className="px-4 py-3 text-sm text-gray-900 dark:text-white font-medium">{session.subject_name || subjects.find((s) => s.id === session.subject_id)?.name || "-"}</td>
                              <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-300">{session.room_name || "-"}</td>
                              <td className="px-4 py-3 text-center">
                                {session.status === "on_time" ? (
                                  <span className="px-2 py-1 text-xs rounded-full bg-green-100 dark:bg-green-950/30 text-green-700 dark:text-green-300">
                                    Tepat Waktu
                                  </span>
                                ) : (
                                  <span className="px-2 py-1 text-xs rounded-full bg-amber-100 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300">
                                    Terlambat
                                  </span>
                                )}
                              </td>
                              <td className="px-4 py-3 text-sm text-center text-gray-600 dark:text-gray-400">
                                {session.lateness_minutes > 0 ? `${session.lateness_minutes} mnt` : "-"}
                              </td>
                              <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-300 whitespace-nowrap">
                                {session.checkout_time ? new Date(session.checkout_time).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }) : "-"}
                              </td>
                              <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-300 whitespace-nowrap">
                                {session.checkout_time && session.teaching_duration_minutes != null ? `${session.teaching_duration_minutes} mnt` : "-"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Link to full report page */}
                <div className="glass-card-light p-6">
                  <p className="text-sm text-gray-600 dark:text-gray-400 mb-3">
                    Buka laporan untuk melihat ringkasan tambahan.
                  </p>
                  <a
                    href="/admin/reports"
                    className="inline-flex items-center gap-2 px-6 py-3 bg-emerald-600 text-white rounded-xl text-sm font-medium hover:bg-emerald-700 transition-colors shadow-emerald-glow"
                  >
                    <FileOutput className="w-5 h-5" />
                    Buka Halaman Laporan Lengkap
                  </a>
                </div>
              </div>
            )}
          </div>
        </div>
            </div>
              {/* Reset Password Modal */}
              <Modal
                isOpen={resetPasswordModal.open}
                onClose={() => setResetPasswordModal({ open: false, teacherId: "", teacherName: "", teacherEmail: "" })}
                title="Reset Password Guru"
                size="md"
              >
                <div className="mb-4 p-4 bg-gray-50 dark:bg-stone-800 rounded-xl">
                  <p className="font-medium text-gray-900 dark:text-white">{resetPasswordModal.teacherName}</p>
                  <p className="text-sm text-gray-600 dark:text-gray-400">{resetPasswordModal.teacherEmail}</p>
                </div>
                <form onSubmit={handleResetPassword} className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      Password Baru (min. 6 karakter)
                    </label>
                    <input
                      type="password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                      autoFocus
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      Konfirmasi Password
                    </label>
                    <input
                      type="password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                    />
                  </div>
                  <div className="flex gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => setResetPasswordModal({ open: false, teacherId: "", teacherName: "", teacherEmail: "" })}
                      className="flex-1 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-800 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
                    >
                      Batal
                    </button>
                    <button
                      type="submit"
                      disabled={resetPasswordLoading}
                      className="flex-1 px-4 py-2 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors disabled:opacity-50"
                    >
                      {resetPasswordLoading ? (
                        <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" fill="none" viewBox="0 0 24 24" aria-hidden="true">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                        </svg>
                      ) : (
                        "Reset Password"
                      )}
                    </button>
                  </div>
                </form>
              </Modal>

              {/* Edit Teacher Modal */}
              <Modal
                isOpen={editTeacherModal.open}
                onClose={() => setEditTeacherModal({ open: false, teacherId: "", teacherName: "", teacherEmail: "", teacherNip: "", newPassword: "", confirmNewPassword: "" })}
                title="Edit Data Guru"
                size="md"
              >
                <form onSubmit={handleEditTeacher} className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      Nama Lengkap
                    </label>
                    <input
                      type="text"
                      value={editTeacherModal.teacherName}
                      onChange={(e) => setEditTeacherModal({ ...editTeacherModal, teacherName: e.target.value })}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                      autoFocus
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      Email (Username Login)
                    </label>
                    <input
                      type="email"
                      value={editTeacherModal.teacherEmail}
                      onChange={(e) => setEditTeacherModal({ ...editTeacherModal, teacherEmail: e.target.value })}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      NIP
                    </label>
                    <input
                      type="text"
                      value={editTeacherModal.teacherNip}
                      onChange={(e) => setEditTeacherModal({ ...editTeacherModal, teacherNip: e.target.value })}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      Password Baru (opsional, min. 6 karakter)
                    </label>
                    <input
                      type="password"
                      value={editTeacherModal.newPassword}
                      onChange={(e) => setEditTeacherModal({ ...editTeacherModal, newPassword: e.target.value })}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      Konfirmasi Password Baru
                    </label>
                    <input
                      type="password"
                      value={editTeacherModal.confirmNewPassword}
                      onChange={(e) => setEditTeacherModal({ ...editTeacherModal, confirmNewPassword: e.target.value })}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                    />
                  </div>
                  <div className="flex gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => setEditTeacherModal({ open: false, teacherId: "", teacherName: "", teacherEmail: "", teacherNip: "", newPassword: "", confirmNewPassword: "" })}
                      className="flex-1 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-800 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
                    >
                      Batal
                    </button>
                    <button
                      type="submit"
                      disabled={editTeacherLoading}
                      className="flex-1 px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50"
                    >
                      {editTeacherLoading ? (
                        <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" fill="none" viewBox="0 0 24 24" aria-hidden="true">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                        </svg>
                      ) : (
                        "Simpan Perubahan"
                      )}
                    </button>
                  </div>
                </form>
              </Modal>

              {/* Animated Delete Confirmation Modal */}
              {confirmDelete && (
                <div
                  className="modal-fixed-overlay flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200"
                >
                  <div className="bg-white dark:bg-stone-900 rounded-2xl shadow-2xl dark:shadow-emerald-glow max-w-md w-full p-6 animate-in zoom-in-95 duration-200 border border-gray-200 dark:border-stone-800">
                    <div className="flex items-center gap-4 mb-4">
                      <div className="w-12 h-12 bg-red-100 dark:bg-red-950/30 rounded-full flex items-center justify-center flex-shrink-0">
                        <svg className="w-6 h-6 text-red-600 dark:text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                        </svg>
                      </div>
                      <div>
                        <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Hapus Data?</h3>
                        <p className="text-sm text-gray-500 dark:text-gray-400">Tindakan ini tidak dapat dibatalkan</p>
                      </div>
                    </div>
                    <div className="bg-gray-50 dark:bg-stone-800 rounded-lg p-4 mb-6">
                      <p className="text-sm text-gray-600 dark:text-gray-300">
                        Anda akan menghapus <span className="font-semibold text-emerald-600 dark:text-emerald-400">{confirmDelete.type}</span>:
                      </p>
                      <p className="text-base font-medium text-gray-900 dark:text-white mt-1">"{confirmDelete.name}"</p>
                    </div>
                    <div className="flex gap-3">
                      <button
                        onClick={() => setConfirmDelete(null)}
                        className="flex-1 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-800 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
                      >
                        Batal
                      </button>
                      <button
                        onClick={handleDeleteConfirm}
                        className="flex-1 px-4 py-2 text-sm font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 transition-colors shadow-emerald-btn"
                      >
                        Ya, Hapus
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Tambah Guru Modal */}
              <Modal
                isOpen={showAddTeacherModal}
                onClose={() => setShowAddTeacherModal(false)}
                title="Tambah Guru"
                size="lg"
              >
                <form onSubmit={handleAddTeacher} className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input type="text" placeholder="Nama Lengkap*" value={newTeacherForm.name}
                      onChange={(e) => setNewTeacherForm({ ...newTeacherForm, name: e.target.value })}
                      className="w-full min-h-[44px] px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700" required />
                    <input type="text" placeholder="NIP*" value={newTeacherForm.nip}
                      onChange={(e) => setNewTeacherForm({ ...newTeacherForm, nip: e.target.value })}
                      className="w-full min-h-[44px] px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700" required />
                  </div>
                  <input type="email" placeholder="Email (untuk login)*" value={newTeacherForm.email}
                    onChange={(e) => setNewTeacherForm({ ...newTeacherForm, email: e.target.value })}
                    className="w-full min-h-[44px] px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700" required />
                  <input type="tel" placeholder="Telepon (opsional)" value={newTeacherForm.phone}
                    onChange={(e) => setNewTeacherForm({ ...newTeacherForm, phone: e.target.value })}
                    className="w-full min-h-[44px] px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700" />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input type="password" placeholder="Password (min. 6 karakter)*" value={newTeacherForm.password}
                      onChange={(e) => setNewTeacherForm({ ...newTeacherForm, password: e.target.value })}
                      className="w-full min-h-[44px] px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700" required />
                    <input type="password" placeholder="Konfirmasi Password*" value={newTeacherForm.confirmPassword}
                      onChange={(e) => setNewTeacherForm({ ...newTeacherForm, confirmPassword: e.target.value })}
                      className="w-full min-h-[44px] px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700" required />
                  </div>
                  <div className="flex flex-col-reverse sm:flex-row gap-3 pt-2">
                    <button type="button" onClick={() => setShowAddTeacherModal(false)}
                      className="flex-1 min-h-[44px] px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-stone-800 rounded-lg hover:bg-gray-200 dark:hover:bg-stone-700">Batal</button>
                    <button type="submit" disabled={addTeacherLoading}
                      className="flex-1 min-h-[44px] btn-primary py-2 text-sm disabled:opacity-50">
                      {addTeacherLoading ? "Menyimpan..." : "Tambah Guru"}
                    </button>
                  </div>
                </form>
              </Modal>

              {/* Tambah Kelas Modal */}
              <Modal
                isOpen={showAddGradeModal}
                onClose={() => setShowAddGradeModal(false)}
                title="Tambah Kelas"
                size="md"
              >
                <form onSubmit={addGrade} className="space-y-3">
                  <div className="space-y-3">
                    <select
                      value={newGrade.jurusan_id}
                      onChange={(e) => setNewGrade({ ...newGrade, jurusan_id: e.target.value })}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                      required
                    >
                      <option value="">Pilih Jurusan*</option>
                      {jurusanList.map((j) => (
                        <option key={j.id} value={j.id}>{j.name} ({j.code})</option>
                      ))}
                    </select>
                    <input
                      type="text"
                      placeholder="Nama Kelas (e.g., 10A)"
                      value={newGrade.name}
                      onChange={(e) => setNewGrade({ ...newGrade, name: e.target.value })}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                      required
                    />
                    <input
                      type="number"
                      placeholder="Tingkat (e.g., 10)"
                      value={newGrade.grade_level}
                      onChange={(e) => setNewGrade({ ...newGrade, grade_level: parseInt(e.target.value) || 1 })}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                      min="1"
                      max="6"
                      required
                    />
                  </div>
                  <div className="flex gap-3 pt-4">
                    <button
                      type="button"
                      onClick={() => setShowAddGradeModal(false)}
                      className="flex-1 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-stone-800 rounded-lg hover:bg-gray-200 dark:hover:bg-stone-700 transition-colors"
                    >
                      Batal
                    </button>
                    <button type="submit" disabled={addGradeLoading} className="flex-1 btn-primary py-2 text-sm disabled:opacity-50">
                      {addGradeLoading ? "Menyimpan..." : "Tambah Kelas"}
                    </button>
                  </div>
                </form>
              </Modal>

              {/* Tambah Mata Pelajaran Modal */}
              <Modal
                isOpen={showAddSubjectModal}
                onClose={() => setShowAddSubjectModal(false)}
                title="Tambah Mata Pelajaran"
                size="md"
              >
                <form onSubmit={addSubject} className="space-y-3">
                  <div className="space-y-3">
                    <select
                      value={newSubject.jurusan_id}
                      onChange={(e) => setNewSubject({ ...newSubject, jurusan_id: e.target.value })}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                      required
                    >
                      <option value="">Pilih Jurusan*</option>
                      {jurusanList.map((j) => (
                        <option key={j.id} value={j.id}>{j.name} ({j.code})</option>
                      ))}
                    </select>
                    <div className="grid grid-cols-2 gap-3">
                      <input
                        type="text"
                        placeholder="Nama Mapel"
                        value={newSubject.name}
                        onChange={(e) => setNewSubject({ ...newSubject, name: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                        required
                      />
                      <input
                        type="text"
                        placeholder="Kode Mapel"
                        value={newSubject.code}
                        onChange={(e) => setNewSubject({ ...newSubject, code: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                        required
                      />
                    </div>
                    <input
                      type="text"
                      placeholder="Deskripsi (opsional)"
                      value={newSubject.description}
                      onChange={(e) => setNewSubject({ ...newSubject, description: e.target.value })}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                    />
                  </div>
                  <div className="flex gap-3 pt-4">
                    <button
                      type="button"
                      onClick={() => setShowAddSubjectModal(false)}
                      className="flex-1 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-stone-800 rounded-lg hover:bg-gray-200 dark:hover:bg-stone-700 transition-colors"
                    >
                      Batal
                    </button>
                    <button type="submit" disabled={addSubjectLoading} className="flex-1 btn-primary py-2 text-sm disabled:opacity-50">
                      {addSubjectLoading ? "Menyimpan..." : "Tambah Mata Pelajaran"}
                    </button>
                  </div>
                </form>
              </Modal>

              {/* Tambah Jurusan Modal */}
              <Modal
                isOpen={showAddJurusanModal}
                onClose={() => setShowAddJurusanModal(false)}
                title="Tambah Jurusan"
                size="md"
              >
                <form onSubmit={addJurusan} className="space-y-3">
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <input
                        type="text"
                        placeholder="Nama Jurusan"
                        value={newJurusan.name}
                        onChange={(e) => setNewJurusan({ ...newJurusan, name: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                        required
                      />
                      <input
                        type="text"
                        placeholder="Kode Jurusan"
                        value={newJurusan.code}
                        onChange={(e) => setNewJurusan({ ...newJurusan, code: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                        required
                      />
                    </div>
                    <input
                      type="text"
                      placeholder="Deskripsi (opsional)"
                      value={newJurusan.description}
                      onChange={(e) => setNewJurusan({ ...newJurusan, description: e.target.value })}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                    />
                  </div>
                  <div className="flex gap-3 pt-4">
                    <button
                      type="button"
                      onClick={() => setShowAddJurusanModal(false)}
                      className="flex-1 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-stone-800 rounded-lg hover:bg-gray-200 dark:hover:bg-stone-700 transition-colors"
                    >
                      Batal
                    </button>
                    <button type="submit" disabled={addJurusanLoading} className="flex-1 btn-primary py-2 text-sm disabled:opacity-50">
                      {addJurusanLoading ? "Menyimpan..." : "Tambah Jurusan"}
                    </button>
                  </div>
                </form>
              </Modal>

              {/* Tambah Jadwal Modal */}
              <Modal
                isOpen={showAddScheduleModal}
                onClose={() => setShowAddScheduleModal(false)}
                title="Tambah Jadwal Kelas"
                size="lg"
              >
                <form onSubmit={addSchedule} className="space-y-3">
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <select
                        value={newSchedule.grade_id}
                        onChange={(e) => setNewSchedule({ ...newSchedule, grade_id: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                        required
                      >
                        <option value="">Pilih Kelas</option>
                        {grades.map((g) => (
                          <option key={g.id} value={g.id}>{g.name}</option>
                        ))}
                      </select>
                      <select
                        value={newSchedule.subject_id}
                        onChange={(e) => setNewSchedule({ ...newSchedule, subject_id: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                        required
                      >
                        <option value="">Pilih Mapel</option>
                        {filteredSubjectsForSchedule.map((s) => (
                          <option key={s.id} value={s.id}>{s.name}</option>
                        ))}
                      </select>
                    </div>
                    <select
                      value={newSchedule.teacher_id}
                      onChange={(e) => setNewSchedule({ ...newSchedule, teacher_id: e.target.value })}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                      required
                    >
                      <option value="">Pilih Guru</option>
                      {teachers.map((t) => (
                        <option key={t.id} value={t.id}>{t.name}</option>
                      ))}
                    </select>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <select
                        value={newSchedule.day_of_week}
                        onChange={(e) => setNewSchedule({ ...newSchedule, day_of_week: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                        required
                      >
                        <option value="">Hari</option>
                        <option value="Senin">Senin</option>
                        <option value="Selasa">Selasa</option>
                        <option value="Rabu">Rabu</option>
                        <option value="Kamis">Kamis</option>
                        <option value="Jumat">Jumat</option>
                        <option value="Sabtu">Sabtu</option>
                        <option value="Minggu">Minggu</option>
                      </select>
                      <input
                        type="time"
                        value={newSchedule.start_time}
                        onChange={(e) => setNewSchedule({ ...newSchedule, start_time: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                        placeholder="Waktu Mulai"
                        required
                      />
                      <input
                        type="time"
                        value={newSchedule.end_time}
                        onChange={(e) => setNewSchedule({ ...newSchedule, end_time: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                        placeholder="Waktu Selesai"
                        required
                      />
                    </div>
                    <select
                      value={newSchedule.room_id}
                      onChange={(e) => setNewSchedule({ ...newSchedule, room_id: e.target.value })}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                    >
                      <option value="">Pilih Ruangan (opsional)</option>
                      {rooms.map((r) => (
                        <option key={r.id} value={r.id}>{r.name} ({r.room_code})</option>
                      ))}
                    </select>
                  </div>
                  <div className="flex gap-3 pt-4">
                    <button
                      type="button"
                      onClick={() => setShowAddScheduleModal(false)}
                      className="flex-1 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-stone-800 rounded-lg hover:bg-gray-200 dark:hover:bg-stone-700 transition-colors"
                    >
                      Batal
                    </button>
                    <button type="submit" disabled={addScheduleLoading} className="flex-1 btn-primary py-2 text-sm disabled:opacity-50">
                      {addScheduleLoading ? "Menyimpan..." : "Tambah Jadwal"}
                    </button>
                  </div>
                </form>
              </Modal>

              {/* Animated Edit Confirmation Modal */}
              {confirmEdit && (
                <div
                  style={{ position: 'fixed', inset: 0, zIndex: 9999 }}
                  className="flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200"
                >
                  <div className="bg-white dark:bg-stone-900 rounded-2xl shadow-2xl dark:shadow-emerald-glow max-w-md w-full p-6 animate-in zoom-in-95 duration-200 border border-gray-200 dark:border-stone-800">
                    <div className="flex items-center gap-4 mb-4">
                      <div className="w-12 h-12 bg-emerald-100 dark:bg-emerald-950/30 rounded-full flex items-center justify-center flex-shrink-0">
                        <svg className="w-6 h-6 text-emerald-600 dark:text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                        </svg>
                      </div>
                      <div>
                        <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Simpan Perubahan?</h3>
                        <p className="text-sm text-gray-500 dark:text-gray-400">Pastikan data sudah benar</p>
                      </div>
                    </div>
                    <div className="bg-gray-50 dark:bg-stone-800 rounded-lg p-4 mb-6">
                      <p className="text-sm text-gray-600 dark:text-gray-300">
                        Update data <span className="font-semibold text-emerald-600 dark:text-emerald-400">{confirmEdit.type}</span>:
                      </p>
                      <p className="text-base font-medium text-gray-900 dark:text-white mt-1">"{confirmEdit.name}"</p>
                    </div>
                    <div className="flex gap-3">
                      <button
                        onClick={() => setConfirmEdit(null)}
                        className="flex-1 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-800 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
                      >
                        Batal
                      </button>
                      <button
                        onClick={handleEditConfirm}
                        className="flex-1 px-4 py-2 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors shadow-emerald-btn"
                      >
                        Ya, Simpan
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Toast Container */}
              <ToastContainer toasts={toasts} remove={error} />

              {/* Logout Confirmation Modal */}
              <LogoutConfirmModal
                open={showLogoutConfirm}
                onConfirm={() => {
                  setShowLogoutConfirm(false);
                  useAuthStore.getState().logout();
                }}
                onCancel={() => setShowLogoutConfirm(false)}
              />

              {/* QR Token Modal - True Center (outside scrollable) */}
              {qrModalOpen && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center min-h-screen bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
                  <div className="glass-card-light p-6 max-w-md w-full mx-auto border-emerald-200/50 dark:border-emerald-900/50 bg-white/95 dark:bg-stone-900/95 animate-in zoom-in-95 duration-200 shadow-2xl">
                    <div className="text-center mb-4">
                      <div className="w-12 h-12 bg-emerald-100 dark:bg-emerald-950/30 rounded-full flex items-center justify-center mx-auto mb-3">
                        <QrCode className="w-6 h-6 text-emerald-600 dark:text-emerald-400" />
                      </div>
                      <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-1">QR Token Generated</h3>
                      <p className="text-sm text-gray-500 dark:text-gray-400 truncate">{qrRoom}</p>
                    </div>

                    <div className="bg-white dark:bg-stone-800 rounded-xl p-6 mb-4 flex items-center justify-center">
                      <QRCodeSVG
                        value={qrToken}
                        size={240}
                        level="L"
                        includeMargin={true}
                        fgColor="#059669"
                        bgColor="#ffffff"
                      />
                    </div>

                    <div className="bg-gray-50 dark:bg-white/10 rounded-xl p-3 mb-4 text-center">
                      <p className="text-xs font-mono break-all text-gray-700 dark:text-gray-300">{qrToken}</p>
                    </div>

                    <div className="flex gap-3">
                      <button
                        onClick={copyToken}
                        className="flex-1 px-4 py-2.5 bg-emerald-600 text-white rounded-lg text-sm font-medium hover:bg-emerald-700 transition-colors flex items-center justify-center gap-2"
                      >
                        {copied ? (
                          <>
                            <Check className="w-4 h-4" />
                            Tersalin!
                          </>
                        ) : (
                          <>
                            <Copy className="w-4 h-4" />
                            Salin Token
                          </>
                        )}
                      </button>
                      <button
                        onClick={() => { setQrToken(""); setQrRoom(""); setQrModalOpen(false); }}
                        className="flex-1 px-4 py-2.5 bg-gray-100 dark:bg-white/10 text-gray-700 dark:text-gray-300 rounded-lg text-sm font-medium hover:bg-gray-200 dark:hover:bg-white/20 transition-colors"
                      >
                        Tutup
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        };

        export default AdminDashboard;