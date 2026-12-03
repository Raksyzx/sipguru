export interface TeachingSession {
  attendance_log_id: string;
  schedule_id: string;
  grade_name: string;
  subject_name: string;
  room_name: string;
  start_time: string;
  end_time: string;
  checkin_time: string;
  checkout_time: string | null;
  duration_minutes: number | null;
  teaching_duration_minutes: number | null;
  checkout_available_at: string;
  can_checkout: boolean;
}

export interface TeachingSessionsResponse {
  server_time: string;
  sessions: TeachingSession[];
}

export interface CheckoutRequest {
  attendance_log_id: string;
  schedule_id?: string;
}

export interface CheckoutResponse extends TeachingSession {
  success: boolean;
  message: string;
}
