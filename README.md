# Upload/Download com S3 (LocalStack) + Auth com DynamoDB

Aplicação simples em Node + Express que:
- Faz upload de arquivos para S3 (LocalStack) e lista/baixa objetos.
- Cria e autentica usuários gravando as credenciais (hash de senha) no DynamoDB (LocalStack).

## Pré-requisitos
- Node 18+
- LocalStack em execução (`SERVICES=s3,dynamodb`, porta 4566). Exemplo rápido:
  ```bash
  docker run -d --name localstack -p 4566:4566 -e SERVICES=s3,dynamodb localstack/localstack
  ```
- AWS CLI/`awslocal` opcionais para inspecionar o bucket manualmente.

## Configuração
1. Copie o template `.env.example` para `.env` e ajuste se precisar:
   ```bash
   cp .env.example .env
   ```
2. Instale dependências:
   ```bash
   npm install
   ```

## Executando
```bash
npm run start
```
O servidor inicia em `http://localhost:3000`. Ao subir, ele garante a existência do bucket indicado em `S3_BUCKET`.

## Rotas
- `POST /upload` — multipart form `file`, salva no S3.
- `GET /files` — lista objetos do bucket.
- `GET /files/:key` — baixa o objeto.
- `DELETE /files/:key` — remove objeto do bucket.
- `POST /auth/register` — body JSON `{ username, password }`, cria usuário na tabela DynamoDB.
- `POST /auth/login` — body JSON `{ username, password }`, valida senha (bcrypt) com hash armazenado e retorna token de sessão (memória).

### Proteção por usuário
- Para usar upload/list/download é obrigatório estar autenticado. Informe o token retornado no login como `Authorization: Bearer <token>`.
- Os arquivos são salvos com prefixo do usuário (ex.: `username/arquivo.ext`) e cada usuário só lista/baixa/exclui seus próprios objetos.

### Páginas web
- `public/auth.html`: login/registro. Salva token em `localStorage` e redireciona.
- `public/app.html`: upload/list/download/delete para o usuário autenticado.
