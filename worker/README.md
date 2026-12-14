# API do blog (Cloudflare Worker + D1)

Comentários sem login (com moderação) e estatística de visitas própria, com painel em `/admin`.
Roda inteiramente no plano gratuito do Cloudflare.

| Endereço | O que é |
|---|---|
| `POST /api/v`, `POST /api/v/fim` | registro de visita e tempo na página (chamados por `_includes/visitas.html`) |
| `GET/POST /api/comentarios` | comentários aprovados / novo comentário (usados por `_includes/comments/proprio.html`) |
| `/admin` | painel: visão geral, lista de acessos (IP, local, provedor…) e moderação |

## Testar localmente

Na raiz do repositório: `docker compose up`. O Worker sobe em <http://localhost:8787> com um banco local
(em `worker/.wrangler/`), e o painel fica em <http://localhost:8787/admin> (senha local: `admin`).

## Publicar no Cloudflare (primeira vez)

Os comandos abaixo rodam dentro de `worker/`, na sua máquina (precisa do Node, que já está instalado).

1. **Crie uma conta gratuita** em <https://dash.cloudflare.com/sign-up>, se ainda não tiver.

2. **Faça login** (abre o navegador para autorizar):

   ```bash
   cd worker
   npm install
   npx wrangler login
   ```

3. **Crie o banco de dados** e copie o `database_id` mostrado para o `wrangler.toml`:

   ```bash
   npx wrangler d1 create blog
   ```

4. **Defina a senha do painel** (vai pedir para digitar):

   ```bash
   npx wrangler secret put ADMIN_PASSWORD
   ```

5. **Publique** (cria as tabelas e envia o Worker):

   ```bash
   npm run deploy
   ```

   No final aparece o endereço, algo como `https://blog-api.<sua-conta>.workers.dev`.
   Abra `<endereço>/admin` para conferir o painel.

6. **Ligue o blog à API** no `_config.yml` e faça o push:

   ```yaml
   comments:
     active: 'proprio'

   blog_api:
     url: 'https://blog-api.<sua-conta>.workers.dev'
   ```

7. **Não conte as suas próprias visitas:** abra o blog uma vez com `?nao-contar` no endereço
   (ex.: `https://nunesabreu.dev/?nao-contar`) em cada navegador que você usa. Para voltar a contar: `?contar`.

## Atualizações futuras

Depois de alterar o código: `cd worker && npm run deploy`.
Se criar uma nova migração em `migrations/`, o mesmo comando a aplica.

## Aviso por e-mail de comentário novo

Usa o [Resend](https://resend.com) (grátis até 3.000 e-mails/mês). Sem verificar domínio, o Resend
só envia para o e-mail da própria conta — o que basta para avisar você.

1. Crie a conta em <https://resend.com/signup> **com o e-mail que deve receber os avisos**.
2. Em **API Keys → Create API Key**, crie uma chave com permissão *Sending access*.
3. Grave os dois segredos (cada comando pede o valor):

   ```bash
   npx wrangler secret put RESEND_API_KEY
   npx wrangler secret put NOTIFY_EMAIL
   ```

O aviso traz autor, e-mail, IP, local, o texto e um botão para o painel. Responder ao e-mail
escreve direto para quem comentou (quando a pessoa informou o e-mail). Sem esses segredos, nada é enviado.

## Opcional: antispam com Turnstile

O formulário já tem um campo isca e um limite de 3 comentários a cada 10 minutos por IP.
Se aparecer spam mesmo assim:

1. No painel do Cloudflare, **Turnstile → Add widget**, domínio `nunesabreu.dev` (e `localhost` para testes).
2. `npx wrangler secret put TURNSTILE_SECRET` com a *secret key*.
3. No `_config.yml`, `blog_api.turnstile_site_key: '<site key>'` e push.

## Opcional: domínio próprio para a API

Se o DNS de `nunesabreu.dev` for movido para o Cloudflare, dá para servir a API em `api.nunesabreu.dev`
(Workers → blog-api → Settings → Domains) e trocar `blog_api.url`. Isso também evita que alguns bloqueadores
de anúncio barrem o domínio `workers.dev`.

## Consultas diretas ao banco

```bash
npx wrangler d1 execute blog --remote --command "SELECT country, COUNT(*) FROM visits GROUP BY 1 ORDER BY 2 DESC"
```

## Dados e privacidade

- Acessos ficam guardados por `RETENTION_DAYS` (365 dias, em `wrangler.toml`); uma rotina diária apaga os antigos.
  Se mudar esse prazo, atualize também a página `privacidade.md`.
- E-mail, IP e navegador de quem comenta só aparecem no painel, nunca na API pública.
- Navegadores automatizados e robôs conhecidos não são contados.
