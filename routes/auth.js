const express = require("express");
const bcrypt = require("bcrypt");
const db = require("../db");

const router = express.Router();

// ===============================
// TABLE USERS
// ===============================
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
`);

// Add missing columns if not exist
db.all("PRAGMA table_info(users)", (err, rows) => {
  const columns = rows.map(r => r.name);
  if (!columns.includes('pseudo')) db.run("ALTER TABLE users ADD COLUMN pseudo TEXT;");
  if (!columns.includes('firstname')) db.run("ALTER TABLE users ADD COLUMN firstname TEXT;");
  if (!columns.includes('lastname')) db.run("ALTER TABLE users ADD COLUMN lastname TEXT;");
  if (!columns.includes('age')) db.run("ALTER TABLE users ADD COLUMN age INTEGER;");
  if (!columns.includes('comments')) db.run("ALTER TABLE users ADD COLUMN comments TEXT;");
  if (!columns.includes('profile_complete')) db.run("ALTER TABLE users ADD COLUMN profile_complete INTEGER DEFAULT 0;");
  if (!columns.includes('banned')) db.run("ALTER TABLE users ADD COLUMN banned INTEGER DEFAULT 0;");
  if (!columns.includes('last_activity')) db.run("ALTER TABLE users ADD COLUMN last_activity DATETIME;");
  if (!columns.includes('circles')) db.run("ALTER TABLE users ADD COLUMN circles TEXT DEFAULT '[]';");
});

// ===============================
// TABLE USER LOGS
// ===============================
db.run(`
  CREATE TABLE IF NOT EXISTS user_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    action TEXT,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

// ===============================
// CREATE DEFAULT ADMIN
// ===============================
db.get(
  "SELECT * FROM users WHERE role = 'maître'",
  (err, row) => {
    if (!row) {
      // Check if there's an existing admin with old role
      db.get("SELECT * FROM users WHERE username = 'admin'", (err, existing) => {
        if (existing) {
          // Update existing admin to maître
          db.run("UPDATE users SET role = 'maître' WHERE username = 'admin'");
          console.log("👑 Admin existant promu Maître : admin / admin123");
        } else {
          // Create new maître
          const hash = bcrypt.hashSync("admin123", 10);
          db.run(
            "INSERT INTO users (username, password, role) VALUES (?, ?, ?)",
            ["admin", hash, "maître"]
          );
          console.log("👑 Maître créé : admin / admin123");
        }
      });
    }
  }
);

// ===============================
// TABLES POLLS
// ===============================
db.run(`
  CREATE TABLE IF NOT EXISTS polls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question TEXT,
    options TEXT, -- JSON array
    created_by INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

db.run(`
  CREATE TABLE IF NOT EXISTS poll_votes (
    poll_id INTEGER,
    user_id INTEGER,
    option_index INTEGER,
    voted_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (poll_id, user_id)
  )
`);

// ===============================
// LOGIN
// ===============================
router.post("/login", (req, res) => {
  const { username, password } = req.body;
  const redirectUrl = req.query.redirect || null;

  db.get(
    "SELECT * FROM users WHERE username = ?",
    [username],
    (err, user) => {
      if (!user) {
        return res.status(401).send("Utilisateur introuvable");
      }

      if (user.banned) {
        return res.status(401).send("Compte banni");
      }

      const valid = bcrypt.compareSync(password, user.password);
      if (!valid) {
        return res.status(401).send("Mot de passe incorrect");
      }

      // SESSION
      req.session.user = {
        id: user.id,
        username: user.username,
        role: user.role,
        profile_complete: user.profile_complete,
      };

      // LOG LOGIN
      db.run("INSERT INTO user_logs (user_id, action) VALUES (?, ?)", [user.id, "login"]);

      // UPDATE LAST ACTIVITY
      db.run("UPDATE users SET last_activity = datetime('now') WHERE id = ?", [user.id]);

      // REDIRECTION APRÈS CONNEXION
      if (user.profile_complete == 0) {
        res.redirect("/profile.html");
      } else if (redirectUrl) {
        res.redirect(redirectUrl);
      } else {
        res.redirect("/dashboard.html");
      }
    }
  );
});

// ===============================
// REGISTER
// ===============================
router.post("/register", (req, res) => {
  const { username, password } = req.body;

  const hash = bcrypt.hashSync(password, 10);

  db.run(
    "INSERT INTO users (username, password, role, pseudo) VALUES (?, ?, ?, ?)",
    [username, hash, "frère", username],
    function (err) {
      if (err) {
        return res.status(400).send("Utilisateur déjà existant");
      }
      res.redirect("/login.html");
    }
  );
});

// ===============================
// LOGOUT
// ===============================
router.get("/logout", (req, res) => {
  if (req.session.user) {
    db.run("INSERT INTO user_logs (user_id, action) VALUES (?, ?)", [req.session.user.id, "logout"]);
  }
  req.session.destroy(() => {
    res.redirect("/");
  });
});

// ===============================
// PROFILE SETUP
// ===============================
router.post("/profile", (req, res) => {
  if (!req.session.user) return res.status(401).send("Connectez-vous");

  const { firstname, lastname, age } = req.body;
  const userId = req.session.user.id;

  db.run(
    "UPDATE users SET firstname = ?, lastname = ?, age = ?, profile_complete = 1 WHERE id = ?",
    [firstname, lastname, age, userId],
    (err) => {
      if (err) return res.status(500).send("Erreur mise à jour profil");
      req.session.user.profile_complete = 1;
      res.redirect("/dashboard.html");
    }
  );
});

// ===============================
// GET PROFILE (for logged users)
// ===============================
router.get("/profile", (req, res) => {
  if (!req.session.user) return res.status(401).send("Connectez-vous");

  const userId = req.session.user.id;

  db.get("SELECT pseudo, firstname, lastname, age, role FROM users WHERE id = ?", [userId], (err, user) => {
    if (err) return res.status(500).send("Erreur chargement profil");
    res.send(user);
  });
});

// ===============================
// UPDATE PROFILE (for logged users)
// ===============================
router.post("/update-profile", (req, res) => {
  if (!req.session.user) return res.status(401).send("Connectez-vous");

  const { firstname, lastname, age } = req.body;
  const userId = req.session.user.id;

  db.run(
    "UPDATE users SET pseudo = ?, firstname = ?, lastname = ?, age = ? WHERE id = ?",
    [req.body.pseudo, firstname, lastname, age, userId],
    (err) => {
      if (err) return res.status(500).send("Erreur mise à jour profil");

      // Log la mise à jour du profil
      db.run("INSERT INTO user_logs (user_id, action) VALUES (?, ?)", [userId, "profile_updated"]);

      res.send({ success: true });
    }
  );
});

// ===============================
// CHANGE PASSWORD (for logged users)
// ===============================
router.post("/change-password", (req, res) => {
  if (!req.session.user) return res.status(401).send("Connectez-vous");

  const { current_password, new_password } = req.body;
  const userId = req.session.user.id;

  // Récupérer le mot de passe actuel de l'utilisateur
  db.get("SELECT password FROM users WHERE id = ?", [userId], (err, user) => {
    if (err) return res.status(500).send("Erreur base de données");

    if (!user) return res.status(404).send("Utilisateur non trouvé");

    // Vérifier que le mot de passe actuel est correct
    const valid = bcrypt.compareSync(current_password, user.password);
    if (!valid) {
      return res.status(400).send("Mot de passe actuel incorrect");
    }

    // Hacher le nouveau mot de passe
    const newHash = bcrypt.hashSync(new_password, 10);

    // Mettre à jour le mot de passe
    db.run(
      "UPDATE users SET password = ? WHERE id = ?",
      [newHash, userId],
      (err) => {
        if (err) return res.status(500).send("Erreur mise à jour mot de passe");

        // Logger le changement de mot de passe
        db.run("INSERT INTO user_logs (user_id, action) VALUES (?, ?)", [userId, "password_changed"]);

        res.send({ success: true });
      }
    );
  });
});

// ===============================
// GET STATS
// ===============================
router.get("/stats", (req, res) => {
  // Total members
  db.get("SELECT COUNT(*) as total FROM users", (err, row) => {
    const total = row ? row.total : 0;
    // Online: last_activity within last 5 minutes
    db.get("SELECT COUNT(*) as online FROM users WHERE last_activity > datetime('now', '-5 minutes')", (err, row2) => {
      const online = row2 ? row2.online : 0;
      res.send({ total, online });
    });
  });
});

module.exports = router;
