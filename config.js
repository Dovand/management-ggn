// config.js - PERBAIKAN
const SUPABASE_URL = 'https://bbdelezeaszaseiofzyi.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJiZGVsZXplYXN6YXNlaW9menlpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTgyMzg0NTAsImV4cCI6MjExMzgxNDQ1MH0.A9ktjmQV6pgBXWgiGWmbTSHILm_7GvjnXm6fygLHcG4';

// ===== INI PERBAIKANNYA =====
window.sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
console.log('✅ Supabase Client ready from config.js');