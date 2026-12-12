// Cloud endpoint for the customer app. The anon key is public by design: every
// table is closed and only the cust_* functions are reachable with it.
window.APP_CONFIG = {
  supabaseUrl: 'https://tayemwnxizkldegzvprc.supabase.co',
  anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRheWVtd254aXprbGRlZ3p2cHJjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY2NDI1MjgsImV4cCI6MjExMjIxODUyOH0.gVo57XPgy_YZiK0sdgKgpcvg5gMpcAubgvYxz0kw5iw',
  shopId: '4f9269cd-1463-47f8-9012-ff6d685bb043',
  // Public half of the Web Push key pair. The private half lives only on the
  // sender (server side) and must never be committed here.
  vapidPublicKey: 'BPtOJ7_KVLuXuCIC9x_0U_DE6gE397xN6VjPEVMzfpXrloIO8xRnB8hl4YSM7F-Y5tNf1V6kbEEj2LuWfT0efPM'
};
