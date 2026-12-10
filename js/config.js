// Endereço e chave pública do projeto no Supabase.
// Onde achar: Supabase > Project Settings > API (ou "Connect").
// A chave "anon / publishable" é pública por natureza: o que protege os dados
// é o login + as permissões do arquivo supabase/schema.sql.
// NUNCA coloque aqui a chave "service_role" / "secret".
window.COTACOES_CONFIG = {
  SUPABASE_URL: "https://zgaqhmmagtnkdgnduwfs.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_gwnLhyJoFldbM5IxddjNCg_6e45l1Ft",
  // Avisos no celular (🔔): chave PÚBLICA VAPID. A privada fica só no Supabase (Edge Functions → Secrets).
  // Vazio = o botão 🔔 Avisos não aparece.
  VAPID_PUBLIC_KEY: "BAQ2iE8Gm1J7qfCuawClgT7OcLhKHPonVxn6at2UyGkgKAhlDLNL7TTliQR1DvwcrLnQzgELXRZOe18Pm9leUQ4"
};
