-- Auditoria 17/12/2026: bucket os-images (fotos das OS, produtos e assinaturas de clientes).
-- Antes: qualquer pessoa SEM login listava e baixava os 579 arquivos (policies SELECT para public)
-- e enviava arquivo de qualquer tipo/tamanho (INSERT para public sem condição).
-- O app nunca lista nem baixa pela API: só faz upload() e getPublicUrl(). O bucket continua público,
-- então os links /storage/v1/object/public/os-images/... seguem abrindo no app, no PDF e no link do cliente.

drop policy if exists "Allow public read access to os-images" on storage.objects;
drop policy if exists "Images are publicly accessible" on storage.objects;
drop policy if exists "Allow public insert to os-images" on storage.objects;

-- Cliente sem login (tela /assinar/:token) só envia a própria assinatura: client-<uuid>.png
drop policy if exists "Cliente envia assinatura em os-images" on storage.objects;
create policy "Cliente envia assinatura em os-images" on storage.objects
    for insert to anon
    with check (
        bucket_id = 'os-images'
        and name ~ '^client-[0-9a-f-]{36}\.png$'
    );
-- Equipe logada continua com a policy "Authenticated users can upload images" (já existente).

-- Só imagens, até 10 MB.
update storage.buckets
   set file_size_limit = 10485760,
       allowed_mime_types = array['image/*']
 where id = 'os-images';
