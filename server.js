// ===============================
// IMPORTS
// ===============================
const express = require("express");
const session = require("express-session");
const path = require("path");
const SQLiteStore = require("connect-sqlite3")(session);

// ===============================
// APP INIT
// ===============================
const app = express();
const PORT = process.env.PORT || 3000;

// ===============================
// MIDDLEWARES GLOBAUX
// ===============================

// Permet de lire les formulaires HTML
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// Gestion des sessions (connexion)
app.use(
  session({
    store: new SQLiteStore({
      db: "sessions.sqlite",
    }),
    secret: process.env.SESSION_SECRET || "super-secret-key-change-moi",
    resave: false,
    saveUninitialized: false,
  })
);

// Fichiers statiques (HTML, CSS, JS)
app.use(express.static(path.join(__dirname, "public")));

// Fichiers uploads (messages et autres)
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Fichiers images privées - route spécifique pour les images privées (inclut aussi uploads/ pour compatibilité)
app.use('/uploads/private', express.static(path.join(__dirname, 'uploads/private')));
app.use('/uploads/private', express.static(path.join(__dirname, 'uploads')));

// ===============================
// INITIALISATION BASE DE DONNÉES
// ===============================
const db = require("./db");

// Tables principales
db.run(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE,
    password TEXT,
    role TEXT DEFAULT 'frère',
    pseudo TEXT,
    firstname TEXT,
    lastname TEXT,
    age INTEGER,
    comments TEXT,
    profile_complete INTEGER DEFAULT 0,
    banned INTEGER DEFAULT 0,
    last_activity DATETIME
  )
`, (err) => {
  if (err) console.error('Erreur création table users:', err);
});

// Tables de chat
db.run(`
  CREATE TABLE IF NOT EXISTS conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    created_by INTEGER,
    type TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`, (err) => {
  if (err) console.error('Erreur création table conversations:', err);
  else console.log('✅ Table conversations créée');
});

db.run(`
  CREATE TABLE IF NOT EXISTS conversation_users (
    conversation_id INTEGER,
    user_id INTEGER
  )
`, (err) => {
  if (err) console.error('Erreur création table conversation_users:', err);
  else console.log('✅ Table conversation_users créée');
});

db.run(`
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER,
    user_id INTEGER,
    content TEXT,
    file_path TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`, (err) => {
  if (err) console.error('Erreur création table messages:', err);
  else console.log('✅ Table messages créée');
});

// Tables admin
db.run(`
  CREATE TABLE IF NOT EXISTS user_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    action TEXT,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`, (err) => {
  if (err) console.error('Erreur création table user_logs:', err);
  else console.log('✅ Table user_logs créée');
});

db.run(`
  CREATE TABLE IF NOT EXISTS polls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question TEXT,
    options TEXT,
    created_by INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`, (err) => {
  if (err) console.error('Erreur création table polls:', err);
  else console.log('✅ Table polls créée');
});

db.run(`
  CREATE TABLE IF NOT EXISTS poll_votes (
    poll_id INTEGER,
    user_id INTEGER,
    option_index INTEGER,
    voted_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (poll_id, user_id)
  )
`, (err) => {
  if (err) console.error('Erreur création table poll_votes:', err);
  else console.log('✅ Table poll_votes créée');
});

db.run(`
  CREATE TABLE IF NOT EXISTS private_folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    parent_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`, (err) => {
  if (err) console.error('Erreur création table private_folders:', err);
  else console.log('✅ Table private_folders créée');
});

db.run(`
  CREATE TABLE IF NOT EXISTS private_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    filename TEXT,
    folder_id INTEGER,
    content TEXT,
    file_type TEXT DEFAULT 'text',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`, (err) => {
  if (err) console.error('Erreur création table private_files:', err);
  else console.log('✅ Table private_files créée');

  // Migration: ajouter la colonne file_type si elle n'existe pas
  db.all("PRAGMA table_info(private_files)", (err, columns) => {
    if (!err) {
      const fileTypeColumn = columns.find(col => col.name === 'file_type');
      if (!fileTypeColumn) {
        db.run("ALTER TABLE private_files ADD COLUMN file_type TEXT DEFAULT 'text'", (err) => {
          if (err) console.error('Erreur migration file_type:', err);
          else console.log('✅ Migration file_type ajoutée');
        });
      }
    }
  });
});

db.run(`
  CREATE TABLE IF NOT EXISTS private_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    filename TEXT,
    original_name TEXT,
    folder_id INTEGER,
    created_by INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (folder_id) REFERENCES private_folders(id),
    FOREIGN KEY (created_by) REFERENCES users(id)
  )
`, (err) => {
  if (err) console.error('Erreur création table private_images:', err);
  else console.log('✅ Table private_images créée');
});

db.run(`
  CREATE TABLE IF NOT EXISTS system_settings (
    id INTEGER PRIMARY KEY,
    disable_general_chat INTEGER DEFAULT 0,
    disable_private_chats INTEGER DEFAULT 0
  )
`, (err) => {
  if (err) console.error('Erreur création table system_settings:', err);
  else console.log('✅ Table system_settings créée');
});

// Tables questionnaire - création simplifiée pour éviter les conflits
db.run(`
  CREATE TABLE IF NOT EXISTS questionnaires (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    created_by INTEGER NOT NULL,
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (created_by) REFERENCES users(id)
  )
`, (err) => {
  if (err) console.error('Erreur création table questionnaires:', err);
  else console.log('✅ Table questionnaires créée');
});

// Créer les tables questions et responses avec vérification
setTimeout(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      questionnaire_id INTEGER NOT NULL,
      question_text TEXT,
      question_type TEXT,
      options TEXT,
      required INTEGER DEFAULT 1,
      order_index INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (questionnaire_id) REFERENCES questionnaires(id) ON DELETE CASCADE
    )
  `, (err) => {
    if (err) console.error('Erreur création table questions:', err);
    else console.log('✅ Table questions créée');
  });

  db.run(`
    CREATE TABLE IF NOT EXISTS questionnaire_responses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      questionnaire_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      question_id INTEGER NOT NULL,
      response_text TEXT,
      response_value INTEGER,
      submitted_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (questionnaire_id) REFERENCES questionnaires(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE
    )
  `, (err) => {
    if (err) console.error('Erreur création table questionnaire_responses:', err);
    else console.log('✅ Table questionnaire_responses créée');
  });
}, 100);

// Créer conversation générale si elle n'existe pas
db.get("SELECT id FROM conversations WHERE id=1", (err, row) => {
  if (!row && !err) {
    db.run("INSERT OR IGNORE INTO conversations (id, name, created_by, type) VALUES (1, 'Général', 1, 'general')");
  }
});

// Créer paramètres par défaut
db.get("SELECT id FROM system_settings WHERE id = 1", (err, row) => {
  if (!row) {
    db.run("INSERT INTO system_settings (id, disable_general_chat, disable_private_chats) VALUES (1, 0, 0)");
  }
});

console.log("✅ Base de données initialisée - prêt pour les questionnaires");

// ===============================
// ROUTES
// ===============================
const authRoutes = require("./routes/auth");
const chatRoutes = require("./routes/chat");
const adminRoutes = require("./routes/admin");
const questionnaireRoutes = require("./routes/questionnaire");

app.use("/auth", authRoutes);
app.use("/chat", chatRoutes);
app.use("/admin", adminRoutes);
app.use("/questionnaire", questionnaireRoutes);

  // Route pour voir les réponses aux questionnaires
  app.get("/questionnaire-responses", (req, res) => {
    if (!req.session.user || req.session.user.role !== 'maître') {
      return res.redirect('/login.html');
    }
    res.sendFile(path.join(__dirname, "public", "questionnaire-responses.html"));
  });

  // ===============================
// ROUTE PAR DÉFAUT
// ===============================
// Attendre 2 secondes pour que les tables soient créées avant de démarrer le serveur
setTimeout(() => {
  app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
  });

  // ===============================
// SERVER START
// ===============================
  app.listen(PORT, () => {
    console.log(`✅ Serveur lancé sur http://localhost:${PORT}`);
  });
}, 2000);
