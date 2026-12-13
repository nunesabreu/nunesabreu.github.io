# Blog do Nu

Meu blog pessoal — <https://nunesabreu.dev>

Feito com [Jekyll](https://jekyllrb.com/) e o tema [Chirpy](https://github.com/cotes2020/jekyll-theme-chirpy) (5.1, com personalizações).

## Rodar localmente

Requer apenas Docker.

```bash
docker compose up
```

Abra <http://localhost:4000>. As alterações aparecem ao salvar. Rascunhos em `_drafts/` também são exibidos.
Junto sobe a API de comentários e estatísticas em <http://localhost:8787> (painel em `/admin`, senha local `admin`).

Para validar exatamente como o deploy faz (build de produção + verificação de links e HTML, sem publicar):

```bash
docker compose run --rm blog bash tools/deploy.sh --dry-run
```

## Publicar

Todo push no branch `main` dispara o workflow [`pages-deploy.yml`](.github/workflows/pages-deploy.yml),
que gera o site e o publica no branch `gh-pages`. O domínio `nunesabreu.dev` está em `CNAME`.

## Estrutura

| Pasta | Conteúdo |
|---|---|
| `_posts/` | Artigos (`AAAA-MM-DD-titulo.md`) |
| `_tabs/` | Páginas do menu lateral (Sobre, Arquivo, etc.) |
| `assets/img/` | Imagens — prefira WebP com até 1200 px de largura |
| `_includes/comments/` | Provedor de comentários (definido em `comments.active` no `_config.yml`) |
| `worker/` | API própria de comentários e estatísticas (Cloudflare Worker) — veja [worker/README.md](worker/README.md) |
