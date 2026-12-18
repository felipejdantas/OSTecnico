// Cópia da versão publicada (v2). Só o dono da assistência (quem não é membro
// de equipe) cria usuários. Com o cadastro público fechado desde 18/12/2026,
// só contas criadas por aqui ou pelo painel existem.
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) throw new Error('Não autenticado')

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

    const callerClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    })
    const { data: { user: caller }, error: callerError } = await callerClient.auth.getUser()
    if (callerError || !caller) throw new Error('Não autenticado')

    const adminClient = createClient(supabaseUrl, serviceRoleKey)

    const { data: existingMembership } = await adminClient
      .from('team_members')
      .select('id')
      .eq('member_user_id', caller.id)
      .maybeSingle()

    if (existingMembership) {
      throw new Error('Apenas o dono da conta pode criar novos usuários')
    }

    const { email, password, name } = await req.json()
    if (!email || !password) throw new Error('E-mail e senha são obrigatórios')
    if (String(password).length < 6) throw new Error('A senha deve ter pelo menos 6 caracteres')

    const { data: created, error: createError } = await adminClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    })
    if (createError) throw createError

    const { error: insertError } = await adminClient.from('team_members').insert({
      owner_id: caller.id,
      member_user_id: created.user.id,
      name: name || null,
      email,
    })

    if (insertError) {
      await adminClient.auth.admin.deleteUser(created.user.id)
      throw insertError
    }

    return new Response(JSON.stringify({ success: true, id: created.user.id }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400,
    })
  }
})
