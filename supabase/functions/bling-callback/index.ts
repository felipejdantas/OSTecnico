import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// Redirect URI cadastrado no app do Bling. Recebe ?code&state, valida o state assinado
// pelo bling-auth-start, troca o code por tokens e guarda em bling_oauth_pendentes.
// Não grava em bling_connections: o app, logado, chama confirmar_bling, que só aceita
// se quem confirma é o mesmo dono que começou (senão um link enviado a outra pessoa
// ligaria o Bling dela à assistência de quem mandou o link).
// Deploy com verify_jwt=false: quem chama é o navegador vindo do Bling, sem sessão.
// Responde sempre com 302 de volta ao app (o gateway do Supabase reescreve HTML para text/plain).

const fromB64url = (s: string) => {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)
  return Uint8Array.from(atob(pad), (c) => c.charCodeAt(0))
}

async function hmacKey(secret: string) {
  return crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

async function readState(state: string, secret: string): Promise<{ t: string; o: string; e: number }> {
  const [payload, sig] = state.split('.')
  if (!payload || !sig) throw new Error('state inválido')
  const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), fromB64url(sig), new TextEncoder().encode(payload))
  if (!ok) throw new Error('state inválido')
  const data = JSON.parse(new TextDecoder().decode(fromB64url(payload)))
  if (!data.t || !data.o || Date.now() > data.e) throw new Error('state expirado, tente conectar de novo')
  return data
}

// Só o próprio app pode receber a volta do Bling. Lista exata: nada de curinga em *.vercel.app
// (qualquer pessoa cria um projeto "os-tecnico-x" lá) nem localhost em produção.
// Para testar em outro endereço, ponha BLING_ORIGENS_PERMITIDAS (separado por vírgula) nos secrets.
const ORIGENS = new Set(
  (Deno.env.get('BLING_ORIGENS_PERMITIDAS') ?? 'https://os-tecnico.vercel.app')
    .split(',').map((s) => s.trim()).filter(Boolean),
)
const origemPermitida = (o: string) => ORIGENS.has(o)

const back = (origin: string, status: 'confirmar' | 'erro', msg?: string, pendente?: string) => {
  const u = new URL('/configuracoes', origin)
  u.searchParams.set('bling', status)
  if (msg) u.searchParams.set('msg', msg.slice(0, 120))
  if (pendente) u.searchParams.set('p', pendente)
  return new Response(null, { status: 302, headers: { Location: u.toString() } })
}

serve(async (req) => {
  const url = new URL(req.url)
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  let origin = ''

  try {
    const code = url.searchParams.get('code')
    const stateParam = url.searchParams.get('state')
    if (!stateParam) throw new Error('state ausente')
    const state = await readState(stateParam, serviceRoleKey)
    if (!origemPermitida(state.o)) throw new Error('origem não permitida')
    origin = state.o

    if (url.searchParams.get('error')) throw new Error('Autorização negada no Bling')
    if (!code) throw new Error('code ausente')

    const clientId = Deno.env.get('BLING_CLIENT_ID')
    const clientSecret = Deno.env.get('BLING_CLIENT_SECRET')
    if (!clientId || !clientSecret) throw new Error('credenciais do Bling não configuradas')

    const res = await fetch('https://www.bling.com.br/Api/v3/oauth/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: '1.0',
        Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
      },
      body: new URLSearchParams({ grant_type: 'authorization_code', code }).toString(),
    })
    const tokens = await res.json().catch(() => ({}))
    if (!res.ok || !tokens.access_token) {
      console.error('bling token error', res.status, JSON.stringify(tokens))
      throw new Error('o Bling recusou o código de autorização')
    }

    const now = Date.now()
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, serviceRoleKey)
    // Pendência não confirmada não fica guardada com token de verdade.
    await admin.from('bling_oauth_pendentes').delete().lt('criado_em', new Date(now - 10 * 60 * 1000).toISOString())
    const { data: pendente, error } = await admin.from('bling_oauth_pendentes').insert({
      tenant_user_id: state.t,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      access_expires_at: new Date(now + (tokens.expires_in ?? 21600) * 1000).toISOString(),
      refresh_expires_at: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
    }).select('id').single()
    if (error) throw error

    return back(origin, 'confirmar', undefined, pendente.id)
  } catch (e) {
    console.error('bling-callback', (e as Error).message)
    // Sem origem confiável (state inválido) não há para onde voltar com segurança.
    if (!origin) return new Response('Falha ao conectar com o Bling.', { status: 400 })
    return back(origin, 'erro', (e as Error).message)
  }
})
