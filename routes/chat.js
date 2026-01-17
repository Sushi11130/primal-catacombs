const express = require("express");
const router = express.Router();
const db = require("../db");

// ===============================
// TABLES
// ===============================
db.run(`
  CREATE TABLE IF NOT EXISTS conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    created_by INTEGER,
    type TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

// Add missing columns if not exist
db.all("PRAGMA table_info(conversations)", (err, rows) => {
  const columns = rows.map(r => r.name);
  if (!columns.includes('name')) db.run("ALTER TABLE conversations ADD COLUMN name TEXT;");
});

// Create general chat if not exists
db.get("SELECT * FROM conversations WHERE id=1", (err, row) => {
  if (!row) {
    db.run("INSERT INTO conversations (id, name, created_by, type) VALUES (1, 'Général', 1, 'general')");
  }
});

db.run(`
  CREATE TABLE IF NOT EXISTS conversation_users (
    conversation_id INTEGER,
    user_id INTEGER
  )
`);

db.run(`
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER,
    user_id INTEGER,
    content TEXT,
    file_path TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

// Add missing columns if not exist
db.all("PRAGMA table_info(messages)", (err, rows) => {
  const columns = rows.map(r => r.name);
  if (!columns.includes('file_path')) db.run("ALTER TABLE messages ADD COLUMN file_path TEXT;");
});

// ===============================
// MIDDLEWARE SIMPLE POUR SESSION
// ===============================
function requireAuth(req, res, next) {
  if (!req.session.user) return res.status(401).send("Connectez-vous");
  next();
}

// ===============================
// UTILISATEURS SÉLECTIONNABLES POUR CRÉATION
// ===============================
router.get("/selectable-users", requireAuth, (req, res) => {
  const user = req.session.user;
  let query = "SELECT id, pseudo FROM users WHERE id != ? AND banned = 0";
  let params = [user.id]; // exclude self and banned

  if (user.role === 'frère') {
    query += " AND role = 'frère'";
  } else if (user.role === 'père') {
    query += " AND role IN ('frère', 'père')";
  }
  // Maître can see all non-banned

  db.all(query, params, (err, users) => {
    if (err) return res.status(500).send("Erreur base de données");
    res.send(users);
  });
});

// ===============================
// CRÉER UNE CONVERSATION
// ===============================
router.post("/create", requireAuth, (req, res) => {
  const { name, user_ids } = req.body; // nom et tableau d'IDs
  const creator = req.session.user;

  if (!user_ids || !Array.isArray(user_ids) || user_ids.length === 0) {
    return res.status(400).send("IDs utilisateurs requis");
  }

  // Vérifier les utilisateurs
  const placeholders = user_ids.map(() => '?').join(',');
  db.all(
    `SELECT id, pseudo, role FROM users WHERE id IN (${placeholders})`,
    user_ids,
    (err, users) => {
      if (err) return res.status(500).send("Erreur recherche utilisateurs");

      const foundIds = users.map(u => u.id);
      const missing = user_ids.filter(id => !foundIds.includes(id));
      if (missing.length > 0) {
        return res.status(400).send(`Utilisateurs introuvables: ${missing.join(', ')}`);
      }

      // Vérifier les permissions basées sur le rôle
      if (creator.role === 'frère' && users.some(u => u.role === 'père')) {
        return res.status(403).send("Frère ne peut pas créer de conversation avec un Père");
      }

      if (creator.role === 'père' && users.some(u => u.role === 'maître')) {
        return res.status(403).send("Père ne peut pas créer de conversation avec un Maître");
      }

      const type = creator.role === "maître" ? "admin" : "normal";

      db.run(
        "INSERT INTO conversations (name, created_by, type) VALUES (?, ?, ?)",
        [name, creator.id, type],
        function (err) {
          if (err) return res.status(500).send("Erreur création conversation");

          const convId = this.lastID;

          // Ajoute tous les utilisateurs
          const stmt = db.prepare(
            "INSERT INTO conversation_users (conversation_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING"
          );

          user_ids.forEach(uid => stmt.run(convId, uid));
          stmt.run(convId, creator.id); // ajoute le créateur
          stmt.finalize();

          // Log la création de conversation privée
          db.run("INSERT INTO user_logs (user_id, action) VALUES (?, ?)", [creator.id, `private_conversation_created_${convId}`]);

          res.send({ conversationId: convId });
        }
      );
    }
  );
});

// ===============================
// LISTER LES CONVERSATIONS (propres)
// ===============================
router.get("/", requireAuth, (req, res) => {
  const user = req.session.user;

  // Tous voient seulement leurs conversations (admins inclus)
  db.all(
    `SELECT c.* FROM conversations c
     JOIN conversation_users cu ON c.id = cu.conversation_id
     WHERE cu.user_id = ?`,
    [user.id],
    (err, rows) => res.send(rows)
  );
});

// ===============================
// LISTER TOUTES LES CONVERSATIONS (admin surveillance)
// ===============================
router.get("/all", requireAuth, (req, res) => {
  const user = req.session.user;

  if (user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  // Maître voit toutes les conversations sauf celles qu'il a créées lui-même
  db.all(
    "SELECT * FROM conversations WHERE created_by != ?",
    [user.id],
    (err, rows) => res.send(rows)
  );
});

// ===============================
// ENVOYER UN MESSAGE
// ===============================
router.post("/message", requireAuth, async (req, res) => {
  const { conversation_id, content } = req.body;
  const user = req.session.user;

  try {
    // Vérifier les paramètres système
    const settings = await new Promise((resolve, reject) => {
      db.get("SELECT disable_general_chat, disable_private_chats FROM system_settings WHERE id = 1", (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });

    // Vérifier si le chat général est désactivé
    if (conversation_id == 1 && settings && settings.disable_general_chat) {
      console.log('Chat général désactivé - Blocage du message de', user.username, 'dans conversation', conversation_id);
      return res.status(403).send("Le chat général est temporairement désactivé par l'administration");
    }

    // Vérifier si les chats privés sont désactivés
    if (conversation_id != 1 && settings && settings.disable_private_chats) {
      return res.status(403).send("Les chats privés sont temporairement désactivés par l'administration");
    }

    // Envoyer le message
    const result = await new Promise((resolve, reject) => {
      db.run(
        "INSERT INTO messages (conversation_id, user_id, content) VALUES (?, ?, ?)",
        [conversation_id, user.id, content],
        function (err) {
          if (err) reject(err);
          else resolve(this.lastID);
        }
      );
    });

    res.send({ messageId: result });

  } catch (error) {
    console.error('Erreur envoi message:', error);
    res.status(500).send("Erreur envoi message");
  }
});

// ===============================
// LISTER LES MESSAGES
// ===============================
router.get("/:conversation_id/messages", requireAuth, (req, res) => {
  const { conversation_id } = req.params;
  const user = req.session.user;

  // Conversation générale accessible à tous
  if (conversation_id == 1) {
    db.all(
      "SELECT m.*, u.pseudo FROM messages m JOIN users u ON m.user_id = u.id WHERE m.conversation_id = ? ORDER BY m.created_at",
      [conversation_id],
      (err, rows) => res.send(rows)
    );
    return;
  }

  // Vérifie si user normal a accès
  if (user.role !== "maître" && user.role !== "admin") {
    db.get(
      "SELECT * FROM conversation_users WHERE conversation_id = ? AND user_id = ?",
      [conversation_id, user.id],
      (err, row) => {
        if (!row) return res.status(403).send("Accès refusé");
        db.all(
          "SELECT m.*, u.pseudo FROM messages m JOIN users u ON m.user_id = u.id WHERE m.conversation_id = ? ORDER BY m.created_at",
          [conversation_id],
          (err, rows) => res.send(rows)
        );
      }
    );
  } else {
    // maîtres et admins voient tout
    db.all(
      "SELECT m.*, u.pseudo FROM messages m JOIN users u ON m.user_id = u.id WHERE m.conversation_id = ? ORDER BY m.created_at",
      [conversation_id],
      (err, rows) => res.send(rows)
    );
  }
});

// ===============================
// SUPPRIMER UNE CONVERSATION
// ===============================
router.delete("/:conversation_id", requireAuth, (req, res) => {
  const { conversation_id } = req.params;
  const user = req.session.user;

  // Vérifie si user est créateur ou admin
  db.get(
    "SELECT created_by FROM conversations WHERE id = ?",
    [conversation_id],
    (err, conv) => {
      if (err) return res.status(500).send("Erreur base de données");
      if (!conv) return res.status(404).send("Conversation non trouvée");

      if (user.role !== "admin" && conv.created_by !== user.id) {
        return res.status(403).send("Accès refusé");
      }

      // Supprimer messages, users, puis conversation
      db.run("DELETE FROM messages WHERE conversation_id = ?", [conversation_id], (err) => {
        if (err) return res.status(500).send("Erreur suppression messages");
        db.run("DELETE FROM conversation_users WHERE conversation_id = ?", [conversation_id], (err) => {
          if (err) return res.status(500).send("Erreur suppression utilisateurs");
          db.run("DELETE FROM conversations WHERE id = ?", [conversation_id], (err) => {
            if (err) return res.status(500).send("Erreur suppression conversation");

            // Log la suppression de conversation privée
            db.run("INSERT INTO user_logs (user_id, action) VALUES (?, ?)", [user.id, `private_conversation_deleted_${conversation_id}`]);

            res.send({ success: true });
          });
        });
      });
    }
  );
});

module.exports = router;
