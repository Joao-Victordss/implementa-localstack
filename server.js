import dotenv from "dotenv";
import express from "express";
import multer from "multer";
import bcrypt from "bcryptjs";
import {
  CreateBucketCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  DeleteObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import {
  CreateTableCommand,
  DescribeTableCommand,
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
} from "@aws-sdk/client-dynamodb";
import path from "path";
import { Readable } from "stream";
import crypto from "crypto";

dotenv.config();

const app = express();
const upload = multer({ storage: multer.memoryStorage() });

const {
  AWS_REGION = "us-east-1",
  AWS_ACCESS_KEY_ID = "test",
  AWS_SECRET_ACCESS_KEY = "test",
  S3_BUCKET = "localstack-bucket",
  S3_ENDPOINT = "http://localhost:4566",
  DDB_ENDPOINT = "http://localhost:4566",
  DDB_TABLE = "users",
  PORT = 3000,
} = process.env;

const s3 = new S3Client({
  region: AWS_REGION,
  endpoint: S3_ENDPOINT,
  credentials: {
    accessKeyId: AWS_ACCESS_KEY_ID,
    secretAccessKey: AWS_SECRET_ACCESS_KEY,
  },
  forcePathStyle: true,
});

const ddb = new DynamoDBClient({
  region: AWS_REGION,
  endpoint: DDB_ENDPOINT,
  credentials: {
    accessKeyId: AWS_ACCESS_KEY_ID,
    secretAccessKey: AWS_SECRET_ACCESS_KEY,
  },
});

app.use(express.json());
app.use(express.static(path.join(process.cwd(), "public")));

app.get("/", (_req, res) => {
  res.redirect("/auth.html");
});

// tokens armazenados em memória (simples para demo)
const sessions = new Map();

async function ensureBucket() {
  try {
    await s3.send(new CreateBucketCommand({ Bucket: S3_BUCKET }));
    console.log(`Bucket '${S3_BUCKET}' criado.`);
  } catch (err) {
    if (err.Code === "BucketAlreadyOwnedByYou" || err.Code === "BucketAlreadyExists") {
      console.log(`Bucket '${S3_BUCKET}' já existe.`);
      return;
    }
    console.error("Erro ao garantir bucket:", err);
    throw err;
  }
}

async function ensureUserTable() {
  try {
    await ddb.send(new DescribeTableCommand({ TableName: DDB_TABLE }));
    console.log(`Tabela '${DDB_TABLE}' já existe.`);
    return;
  } catch (err) {
    if (err.name !== "ResourceNotFoundException") {
      console.error("Erro ao descrever tabela:", err);
      throw err;
    }
  }

  try {
    await ddb.send(
      new CreateTableCommand({
        TableName: DDB_TABLE,
        AttributeDefinitions: [{ AttributeName: "username", AttributeType: "S" }],
        KeySchema: [{ AttributeName: "username", KeyType: "HASH" }],
        BillingMode: "PAY_PER_REQUEST",
      })
    );
    console.log(`Tabela '${DDB_TABLE}' criada.`);
  } catch (err) {
    console.error("Erro ao criar tabela:", err);
    throw err;
  }
}

async function getUser(username) {
  const { Item } = await ddb.send(
    new GetItemCommand({
      TableName: DDB_TABLE,
      Key: { username: { S: username } },
    })
  );
  if (!Item) return null;
  return {
    username: Item.username.S,
    passwordHash: Item.passwordHash.S,
  };
}

function authRequired(req, res, next) {
  const auth = req.headers.authorization || "";
  const [scheme, token] = auth.split(" ");
  if (scheme !== "Bearer" || !token || !sessions.has(token)) {
    return res.status(401).json({ error: "Não autenticado" });
  }
  req.user = sessions.get(token);
  next();
}

app.post("/auth/register", async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: "username e password são obrigatórios" });
  }

  try {
    const existing = await getUser(username);
    if (existing) {
      return res.status(409).json({ error: "Usuário já existe" });
    }
    const passwordHash = await bcrypt.hash(password, 10);
    await ddb.send(
      new PutItemCommand({
        TableName: DDB_TABLE,
        Item: {
          username: { S: username },
          passwordHash: { S: passwordHash },
        },
        ConditionExpression: "attribute_not_exists(username)",
      })
    );
    return res.json({ message: "Usuário criado" });
  } catch (err) {
    console.error("Erro ao registrar:", err);
    return res.status(500).json({ error: "Falha ao registrar" });
  }
});

app.post("/auth/login", async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: "username e password são obrigatórios" });
  }
  try {
    const user = await getUser(username);
    if (!user) {
      return res.status(401).json({ error: "Credenciais inválidas" });
    }
    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) {
      return res.status(401).json({ error: "Credenciais inválidas" });
    }
    const token = crypto.randomUUID();
    sessions.set(token, { username });
    return res.json({ message: "Autenticado", token });
  } catch (err) {
    console.error("Erro ao autenticar:", err);
    return res.status(500).json({ error: "Falha ao autenticar" });
  }
});

app.post("/upload", authRequired, upload.single("file"), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: "Nenhum arquivo enviado" });
  }

  const key = `${req.user.username}/${Date.now()}-${req.file.originalname}`;
  const params = {
    Bucket: S3_BUCKET,
    Key: key,
    Body: req.file.buffer,
    ContentType: req.file.mimetype,
  };

  try {
    await s3.send(new PutObjectCommand(params));
    return res.json({ message: "Upload concluído", key: params.Key });
  } catch (err) {
    console.error("Erro no upload:", err);
    return res.status(500).json({ error: "Falha ao fazer upload" });
  }
});

app.get("/files", authRequired, async (req, res) => {
  try {
    const response = await s3.send(
      new ListObjectsV2Command({
        Bucket: S3_BUCKET,
        Prefix: `${req.user.username}/`,
      })
    );
    const items = (response.Contents || []).map((obj) => ({
      key: obj.Key?.replace(`${req.user.username}/`, ""),
      size: obj.Size,
      lastModified: obj.LastModified,
    }));
    return res.json({ files: items });
  } catch (err) {
    console.error("Erro ao listar arquivos:", err);
    return res.status(500).json({ error: "Falha ao listar arquivos" });
  }
});

app.get("/files/:key", authRequired, async (req, res) => {
  const key = decodeURIComponent(req.params.key);
  const fullKey = `${req.user.username}/${key}`;
  try {
    const response = await s3.send(
      new GetObjectCommand({
        Bucket: S3_BUCKET,
        Key: fullKey,
      })
    );
    // Stream object to client for memory safety
    const stream = response.Body;
    const readable = stream instanceof Readable ? stream : Readable.from(stream);
    res.setHeader("Content-Type", response.ContentType || "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(key)}"`);
    readable.pipe(res);
  } catch (err) {
    console.error("Erro ao baixar arquivo:", err);
    if (err.$metadata?.httpStatusCode === 404) {
      return res.status(404).json({ error: "Arquivo não encontrado" });
    }
    return res.status(500).json({ error: "Falha ao baixar arquivo" });
  }
});

app.delete("/files/:key", authRequired, async (req, res) => {
  const key = decodeURIComponent(req.params.key);
  const fullKey = `${req.user.username}/${key}`;
  try {
    await s3.send(
      new DeleteObjectCommand({
        Bucket: S3_BUCKET,
        Key: fullKey,
      })
    );
    return res.json({ message: "Arquivo removido" });
  } catch (err) {
    console.error("Erro ao deletar arquivo:", err);
    return res.status(500).json({ error: "Falha ao deletar arquivo" });
  }
});

app.listen(PORT, async () => {
  await ensureBucket();
  await ensureUserTable();
  console.log(`Servidor rodando em http://localhost:${PORT}`);
});
