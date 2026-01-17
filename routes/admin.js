const express = require("express");
const db = require("../db");
const multer = require("multer");
const fs = require('fs');
const path = require('path');

const upload = multer({ dest: 'uploads/' });
const router = express.Router();

db.run(`
  CREATE TABLE IF NOT EXISTS system_settings (
    id INTEGER PRIMARY KEY,
    disable_general_chat INTEGER DEFAULT 0,
    disable_private_chats INTEGER DEFAULT 0
  )
`);

// Insérer les paramètres par défaut si pas existants
db.get("SELECT id FROM system_settings WHERE id = 1", (err, row) => {
  if (!row) {
    db.run("INSERT INTO system_settings (id, disable_general_chat, disable_private_chats) VALUES (1, 0, 0)");
  }
});
router.get("/users", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  db.all("SELECT id, pseudo, role, banned FROM users", [], (err, rows) => {
    if (err) return res.status(500).send("Erreur base de données");
    res.send(rows);
  });
});

// Détails utilisateur
router.get("/users/:id", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  const userId = req.params.id;

  db.get("SELECT * FROM users WHERE id = ?", [userId], (err, user) => {
    if (err) return res.status(500).send("Erreur base de données");
    if (!user) return res.status(404).send("Utilisateur non trouvé");

    // Récupérer les conversations de l'utilisateur
    db.all(
      `SELECT c.* FROM conversations c
       JOIN conversation_users cu ON c.id = cu.conversation_id
       WHERE cu.user_id = ?`,
      [userId],
      (err, convs) => {
        if (err) return res.status(500).send("Erreur conversations");
        res.send({ user, conversations: convs });
      }
    );
  });
});

// Mettre à jour commentaires
router.post("/users/:id/comments", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  const userId = req.params.id;
  const { comments } = req.body;

  db.run(
    "UPDATE users SET comments = ? WHERE id = ?",
    [comments, userId],
    (err) => {
      if (err) return res.status(500).send("Erreur mise à jour");

      // Log la mise à jour des commentaires
      db.run("INSERT INTO user_logs (user_id, action) VALUES (?, ?)", [req.session.user.id, `comments_updated_user_${userId}`]);

      res.send({ success: true });
    }
  );
});

// Mettre à jour détails utilisateur (maître)
router.put("/users/:id", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  const userId = req.params.id;
  const { pseudo, firstname, lastname, age, role, banned, circles } = req.body;

  db.run(
    "UPDATE users SET pseudo = ?, firstname = ?, lastname = ?, age = ?, role = ?, banned = ?, circles = ? WHERE id = ?",
    [pseudo, firstname, lastname, age, role, banned ? 1 : 0, circles || '[]', userId],
    (err) => {
      if (err) return res.status(500).send("Erreur mise à jour");
      res.send({ success: true });
    }
  );
});

// Logs des connexions
router.get("/logs", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  db.all(
    `SELECT l.*, u.pseudo FROM user_logs l
     JOIN users u ON l.user_id = u.id
     ORDER BY l.timestamp DESC`,
    [],
    (err, rows) => {
      if (err) return res.status(500).send("Erreur base de données");
      res.send(rows);
    }
  );
});

// Lister les sondages
router.get("/polls", (req, res) => {
  db.all("SELECT * FROM polls ORDER BY created_at DESC", [], (err, polls) => {
    if (err) return res.status(500).send("Erreur base de données");

    // Pour chaque sondage, compter les votes
    const results = [];
    let count = polls.length;

    if (count === 0) return res.send([]);

    polls.forEach(poll => {
      const options = JSON.parse(poll.options);
      db.all("SELECT option_index, COUNT(*) as count FROM poll_votes WHERE poll_id = ? GROUP BY option_index", [poll.id], (err, votes) => {
        const voteCounts = {};
        votes.forEach(v => voteCounts[v.option_index] = v.count);
        results.push({
          ...poll,
          options: options.map((opt, idx) => ({ text: opt, votes: voteCounts[idx] || 0 })),
          totalVotes: votes.reduce((sum, v) => sum + v.count, 0)
        });
        if (--count === 0) res.send(results);
      });
    });
  });
});

// Créer un sondage (maître uniquement)
router.post("/polls", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  const { question, options } = req.body;
  if (!question || !options || !Array.isArray(options) || options.length < 2) {
    return res.status(400).send("Question et au moins 2 options requis");
  }

  db.run(
    "INSERT INTO polls (question, options, created_by) VALUES (?, ?, ?)",
    [question, JSON.stringify(options), req.session.user.id],
    function (err) {
      if (err) return res.status(500).send("Erreur création sondage");

      // Log la création du sondage
      db.run("INSERT INTO user_logs (user_id, action) VALUES (?, ?)", [req.session.user.id, `poll_created_${this.lastID}`]);

      res.send({ pollId: this.lastID });
    }
  );
});

// Voter pour un sondage
router.post("/polls/:id/vote", (req, res) => {
  if (!req.session.user) return res.status(401).send("Connectez-vous");

  const { option_index } = req.body;
  const pollId = req.params.id;
  const userId = req.session.user.id;

  // Vérifier si déjà voté
  db.get("SELECT * FROM poll_votes WHERE poll_id = ? AND user_id = ?", [pollId, userId], (err, vote) => {
    if (vote) return res.status(400).send("Déjà voté");

    db.run(
      "INSERT INTO poll_votes (poll_id, user_id, option_index) VALUES (?, ?, ?)",
      [pollId, userId, option_index],
      (err) => {
        if (err) return res.status(500).send("Erreur vote");
        res.send({ success: true });
      }
    );
  });
});

// Supprimer un sondage (maître uniquement)
router.delete("/polls/:id", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  const pollId = req.params.id;

  db.run("DELETE FROM poll_votes WHERE poll_id = ?", [pollId], (err) => {
    if (err) return res.status(500).send("Erreur suppression votes");
    db.run("DELETE FROM polls WHERE id = ?", [pollId], (err) => {
      if (err) return res.status(500).send("Erreur suppression sondage");
      res.send({ success: true });
    });
  });
});

// Détails des votes d'un sondage (maître uniquement)
router.get("/polls/:id/votes", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  const pollId = req.params.id;

  db.all(
    `SELECT pv.option_index, u.pseudo FROM poll_votes pv
     JOIN users u ON pv.user_id = u.id
     WHERE pv.poll_id = ?
     ORDER BY pv.option_index`,
    [pollId],
    (err, votes) => {
      if (err) return res.status(500).send("Erreur récupération votes");

      // Grouper par option
      const details = {};
      votes.forEach(vote => {
        if (!details[vote.option_index]) details[vote.option_index] = [];
        details[vote.option_index].push(vote.pseudo);
      });

      res.send(details);
    }
  );
});

// Créer utilisateur Anonyme si pas existe
db.get("SELECT * FROM users WHERE id = 0", (err, row) => {
  if (!row) {
    db.run("INSERT INTO users (id, username, pseudo, role) VALUES (0, 'anonyme', 'Anonyme', 'system')");
  }
});

// Liste des utilisateurs pour envoi anonyme (maître uniquement)
router.get("/users-list", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  db.all("SELECT id, pseudo FROM users WHERE id != 0", [], (err, users) => {
    if (err) return res.status(500).send("Erreur base de données");
    res.send(users);
  });
});

// Envoyer un message anonyme (maître uniquement)
router.post("/anonymous-message", upload.single('file'), (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  const { to_user_id, content } = req.body;
  const file_path = req.file ? req.file.path : null;

  if (!to_user_id || !content) {
    return res.status(400).send("Destinataire et contenu requis");
  }

  // Check if conversation exists between 0 and to_user_id
  db.get(
    "SELECT c.id FROM conversations c JOIN conversation_users cu1 ON c.id = cu1.conversation_id JOIN conversation_users cu2 ON c.id = cu2.conversation_id WHERE cu1.user_id = 0 AND cu2.user_id = ?",
    [to_user_id],
    (err, conv) => {
      if (conv) {
        // Send message
        db.run("INSERT INTO messages (conversation_id, user_id, content, file_path) VALUES (?, 0, ?, ?)", [conv.id, content, file_path], function (err) {
          if (err) return res.status(500).send("Erreur envoi message");
          res.send({ messageId: this.lastID });
        });
      } else {
        // Create conversation
        db.run("INSERT INTO conversations (name, created_by, type) VALUES ('Messages Anonymes', ?, 'anonymous')", [req.session.user.id], function (err) {
          if (err) return res.status(500).send("Erreur création conversation");
          const convId = this.lastID;
          db.run("INSERT INTO conversation_users (conversation_id, user_id) VALUES (?, 0)", [convId]);
          db.run("INSERT INTO conversation_users (conversation_id, user_id) VALUES (?, ?)", [convId, to_user_id]);
          // Send message
          db.run("INSERT INTO messages (conversation_id, user_id, content, file_path) VALUES (?, 0, ?, ?)", [convId, content, file_path], function (err) {
            if (err) return res.status(500).send("Erreur envoi message");
            res.send({ messageId: this.lastID });
          });
        });
      }
    }
  );
});

// Espaces personnels isolés - Chaque utilisateur voit ses propres fichiers
router.get("/private-items", (req, res) => {
  if (!req.session.user) {
    return res.status(401).send("Connectez-vous");
  }

  const folderId = req.query.folder_id || null;
  const userId = req.session.user.id;

  // Get folders and files in current folder for this user
  db.all("SELECT id, name FROM private_folders WHERE parent_id IS ? AND user_id = ?", [folderId, userId], (err, folders) => {
    if (err) return res.status(500).send("Erreur récupération dossiers");
    db.all("SELECT id, filename, file_type FROM private_files WHERE folder_id IS ? AND user_id = ?", [folderId, userId], (err, files) => {
      if (err) return res.status(500).send("Erreur récupération fichiers");
      res.send({ folders, files });
    });
  });
});

// Accès admin aux fichiers d'un utilisateur spécifique
router.get("/user-files/:userId", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé - Admin requis");
  }

  const targetUserId = req.params.userId;
  const folderId = req.query.folder_id || null;

  // Récupérer les fichiers de l'utilisateur spécifique
  db.all("SELECT id, filename, file_type FROM private_files WHERE folder_id IS ? AND user_id = ?", [folderId, targetUserId], (err, files) => {
    if (err) return res.status(500).send("Erreur récupération fichiers");

    // Récupérer les dossiers de l'utilisateur spécifique
    db.all("SELECT id, name FROM private_folders WHERE parent_id IS ? AND user_id = ?", [folderId, targetUserId], (err, folders) => {
      if (err) return res.status(500).send("Erreur récupération dossiers");

      // Récupérer les images de l'utilisateur spécifique
      db.all("SELECT id, filename, original_name FROM private_images WHERE folder_id IS ? AND user_id = ?", [folderId, targetUserId], (err, images) => {
        if (err) return res.status(500).send("Erreur récupération images");

        res.send({
          files: files || [],
          folders: folders || [],
          images: images || []
        });
      });
    });
  });
});

router.get("/private-files/:id", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  const fileId = req.params.id;
  db.get("SELECT * FROM private_files WHERE id = ?", [fileId], (err, file) => {
    if (err) return res.status(500).send("Erreur récupération fichier");
    res.send(file);
  });
});

router.post("/private-folders", (req, res) => {
  if (!req.session.user) {
    return res.status(401).send("Connectez-vous");
  }

  const { name, parent_id } = req.body;
  const userId = req.session.user.id;
  if (!name) return res.status(400).send("Nom requis");

  // Vérifier que le dossier parent appartient à l'utilisateur (ou à l'admin)
  const whereClause = req.session.user.role === "maître" ? "id = ?" : "id = ? AND user_id = ?";
  const whereParams = req.session.user.role === "maître" ? [parent_id] : [parent_id, userId];

  if (parent_id) {
    db.get(`SELECT id FROM private_folders WHERE ${whereClause}`, whereParams, (err, folder) => {
      if (err || !folder) {
        return res.status(403).send("Dossier parent non accessible");
      }

      // Créer le dossier
      createFolder();
    });
  } else {
    // Créer le dossier à la racine
    createFolder();
  }

  function createFolder() {
    db.run(
      "INSERT INTO private_folders (name, parent_id, user_id) VALUES (?, ?, ?)",
      [name, parent_id || null, userId],
      function (err) {
        if (err) {
          console.error('Erreur création dossier:', err);
          return res.status(500).send("Erreur création dossier");
        }
        res.send({ folderId: this.lastID });
      }
    );
  }
});

router.put("/private-files/:id", (req, res) => {
  if (!req.session.user) {
    return res.status(401).send("Connectez-vous");
  }

  const { filename, content } = req.body;
  const fileId = req.params.id;
  const userId = req.session.user.id;

  // Vérifier que le fichier appartient à l'utilisateur (ou à l'admin)
  const whereClause = req.session.user.role === "maître" ? "id = ?" : "id = ? AND user_id = ?";
  const whereParams = req.session.user.role === "maître" ? [fileId] : [fileId, userId];

  db.run(
    `UPDATE private_files SET filename = ?, content = ?, updated_at = datetime('now') WHERE ${whereClause}`,
    [filename, content, ...whereParams],
    (err) => {
      if (err) {
        return res.status(500).send("Erreur mise à jour fichier");
      }
      res.send({ success: true });
    }
  );
});

router.delete("/private-files/:id", (req, res) => {
  if (!req.session.user) {
    return res.status(401).send("Connectez-vous");
  }

  const fileId = req.params.id;
  const userId = req.session.user.id;

  // Vérifier que le fichier appartient à l'utilisateur (ou à l'admin)
  const whereClause = req.session.user.role === "maître" ? "id = ?" : "id = ? AND user_id = ?";
  const whereParams = req.session.user.role === "maître" ? [fileId] : [fileId, userId];

  db.run(`DELETE FROM private_files WHERE ${whereClause}`, whereParams, (err) => {
    if (err) {
      return res.status(500).send("Erreur suppression fichier");
    }
    res.send({ success: true });
  });
});

router.post("/private-files", (req, res) => {
  if (!req.session.user) {
    return res.status(401).send("Connectez-vous");
  }

  const { filename, folder_id, content, file_type } = req.body;
  const userId = req.session.user.id;
  if (!filename || !content) {
    return res.status(400).send("Nom et contenu requis");
  }

  // Vérifier que le folder_id appartient à l'utilisateur (ou à l'admin)
  const whereClause = req.session.user.role === "maître" ? "id = ?" : "id = ? AND user_id = ?";
  const whereParams = req.session.user.role === "maître" ? [folder_id] : [folder_id, userId];

  if (folder_id) {
    db.get(`SELECT id FROM private_folders WHERE ${whereClause}`, whereParams, (err, folder) => {
      if (err || !folder) {
        return res.status(403).send("Dossier non accessible");
      }

      // Créer le fichier
      createFile();
    });
  } else {
    // Créer le fichier à la racine
    createFile();
  }

  function createFile() {
    console.log('Route POST private-files - payload reçu:', { filename, folder_id, content: content.substring(0, 50) + '...', file_type, userId });

    db.run(
      "INSERT INTO private_files (filename, folder_id, content, file_type, user_id) VALUES (?, ?, ?, ?, ?)",
      [filename, folder_id || null, content, file_type || 'text', userId],
      function (err) {
        if (err) {
          console.error('Erreur insertion fichier:', err);
          return res.status(500).send("Erreur création fichier");
        }

        console.log('Fichier créé avec ID:', this.lastID, 'pour user:', userId);
        res.send({ fileId: this.lastID });
      }
    );
  }
});

router.put("/private-files/:id", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  const { filename, content } = req.body;
  const fileId = req.params.id;

  db.run(
    "UPDATE private_files SET filename = ?, content = ?, updated_at = datetime('now') WHERE id = ?",
    [filename, content, fileId],
    (err) => {
      if (err) return res.status(500).send("Erreur mise à jour fichier");
      res.send({ success: true });
    }
  );
});

router.delete("/private-files/:id", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  const fileId = req.params.id;

  db.run("DELETE FROM private_files WHERE id = ?", [fileId], (err) => {
    if (err) return res.status(500).send("Erreur suppression fichier");
    res.send({ success: true });
  });
});

router.delete("/private-folders/:id", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  const folderId = req.params.id;

  // Delete all subfolders and files recursively (simplified)
  db.run("DELETE FROM private_folders WHERE parent_id = ?", [folderId]);
  db.run("DELETE FROM private_files WHERE folder_id = ?", [folderId]);
  db.run("DELETE FROM private_folders WHERE id = ?", [folderId], (err) => {
    if (err) return res.status(500).send("Erreur suppression dossier");
    res.send({ success: true });
  });
});

const imageUpload = multer({
  dest: path.join(__dirname, '../uploads/private/'),
  filename: (req, file, cb) => {
    // Générer un nom unique avec l'extension originale
    const uniqueName = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const extension = path.extname(file.originalname);
    cb(null, uniqueName + extension);
  },
  fileFilter: (req, file, cb) => {
    // Accepter seulement les images
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Seules les images sont autorisées'));
    }
  },
  limits: {
    fileSize: 10 * 1024 * 1024 // 10MB max
  }
});

router.post("/private-images", upload.single('image'), (req, res) => {
  if (!req.session.user) {
    return res.status(401).send("Connectez-vous");
  }

  if (!req.file) {
    return res.status(400).send("Aucune image fournie");
  }

  const { folder_id } = req.body;
  const filename = req.file.filename;
  const originalName = req.file.originalname;
  const userId = req.session.user.id;

  // Vérifier que le folder_id appartient à l'utilisateur (ou à l'admin)
  const whereClause = req.session.user.role === "maître" ? "id = ?" : "id = ? AND user_id = ?";
  const whereParams = req.session.user.role === "maître" ? [folder_id] : [folder_id, userId];

  if (folder_id) {
    db.get(`SELECT id FROM private_folders WHERE ${whereClause}`, whereParams, (err, folder) => {
      if (err || !folder) {
        return res.status(403).send("Dossier non accessible");
      }

      // Upload l'image
      uploadImage();
    });
  } else {
    // Upload à la racine
    uploadImage();
  }

  function uploadImage() {
    db.run(
      "INSERT INTO private_images (filename, original_name, folder_id, created_by, user_id) VALUES (?, ?, ?, ?, ?)",
      [filename, originalName, folder_id || null, userId, userId],
      function(err) {
        if (err) {
          console.error('Erreur sauvegarde image:', err);
          return res.status(500).send("Erreur sauvegarde image");
        }
        res.send({ imageId: this.lastID, filename });
      }
    );
  }
});

// Récupérer les images privées de l'utilisateur connecté
router.get("/private-images", (req, res) => {
  if (!req.session.user) {
    return res.status(401).send("Connectez-vous");
  }

  const folderId = req.query.folder_id || null;
  const userId = req.session.user.id;

  db.all("SELECT * FROM private_images WHERE folder_id IS ? AND user_id = ? ORDER BY created_at DESC", [folderId, userId], (err, images) => {
    if (err) return res.status(500).send("Erreur récupération images");
    res.send(images);
  });
});

// Supprimer une image privée
router.delete("/private-images/:id", (req, res) => {
  if (!req.session.user) {
    return res.status(401).send("Connectez-vous");
  }

  const imageId = req.params.id;
  const userId = req.session.user.id;

  // Vérifier que l'image appartient à l'utilisateur (ou à l'admin)
  const whereClause = req.session.user.role === "maître" ? "id = ?" : "id = ? AND user_id = ?";
  const whereParams = req.session.user.role === "maître" ? [imageId] : [imageId, userId];

  // Récupérer le nom du fichier avant suppression
  db.get(`SELECT filename FROM private_images WHERE ${whereClause}`, whereParams, (err, image) => {
    if (err) return res.status(500).send("Erreur récupération image");

    if (image) {
      // Supprimer le fichier physique
      const fs = require('fs');
      const path = require('path');
      const filePath = path.join('uploads/private/', image.filename);
      fs.unlink(filePath, (err) => {
        if (err) console.error('Erreur suppression fichier:', err);
        // Continuer même si la suppression du fichier échoue
      });
    }

    // Supprimer de la base de données
    db.run(`DELETE FROM private_images WHERE ${whereClause}`, whereParams, (err) => {
      if (err) return res.status(500).send("Erreur suppression image");
      res.send({ success: true });
    });
  });
});

db.run(`
  CREATE TABLE IF NOT EXISTS private_folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    parent_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

db.run(`
  CREATE TABLE IF NOT EXISTS private_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    filename TEXT,
    folder_id INTEGER,
    content TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

router.put("/private-files/:id/move", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  const fileId = req.params.id;
  const { folder_id } = req.body;

  db.run(
    "UPDATE private_files SET folder_id = ? WHERE id = ?",
    [folder_id || null, fileId],
    (err) => {
      if (err) return res.status(500).send("Erreur déplacement fichier");

      // Log le déplacement du fichier
      db.run("INSERT INTO user_logs (user_id, action) VALUES (?, ?)", [req.session.user.id, `private_file_moved_${fileId}`]);

      res.send({ success: true });
    }
  );
});

router.put("/private-images/:id/move", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  const imageId = req.params.id;
  const { folder_id } = req.body;

  db.run(
    "UPDATE private_images SET folder_id = ? WHERE id = ?",
    [folder_id || null, imageId],
    (err) => {
      if (err) return res.status(500).send("Erreur déplacement image");
      res.send({ success: true });
    }
  );
});

router.get("/private-folders", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  db.all("SELECT id, name FROM private_folders ORDER BY name", [], (err, folders) => {
    if (err) return res.status(500).send("Erreur récupération dossiers");
    res.send(folders);
  });
});

// Récupérer le parent d'un dossier
// Récupérer les paramètres système
router.get("/settings", (req, res) => {
  db.get("SELECT * FROM system_settings WHERE id = 1", (err, settings) => {
    if (err) return res.status(500).send("Erreur base de données");
    res.send(settings || { disable_general_chat: false, disable_private_chats: false });
  });
});

// Mettre à jour les paramètres système
router.post("/settings", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  const { key, value } = req.body;

  if (key === 'disable_general_chat') {
    db.run("UPDATE system_settings SET disable_general_chat = ? WHERE id = 1", [value ? 1 : 0], (err) => {
      if (!err) {
        const action = value ? 'general_chat_disabled' : 'general_chat_enabled';
        db.run("INSERT INTO user_logs (user_id, action) VALUES (?, ?)", [req.session.user.id, action]);
      }
    });
  } else if (key === 'disable_private_chats') {
    db.run("UPDATE system_settings SET disable_private_chats = ? WHERE id = 1", [value ? 1 : 0], (err) => {
      if (!err) {
        const action = value ? 'private_chats_disabled' : 'private_chats_enabled';
        db.run("INSERT INTO user_logs (user_id, action) VALUES (?, ?)", [req.session.user.id, action]);
      }
    });
  }

  res.send({ success: true });
});

// Réinitialiser tous les logs
router.post("/reset-logs", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  db.run("DELETE FROM user_logs", (err) => {
    if (err) {
      console.error('Erreur suppression logs:', err);
      return res.status(500).send("Erreur lors de la suppression des logs");
    }

    console.log('Tous les logs supprimés par', req.session.user.username);
    res.send({ success: true, message: "Tous les logs ont été supprimés" });
  });
});

// Réinitialiser le chat général (supprimer tous les messages)
router.post("/reset-general-chat", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  db.run("DELETE FROM messages WHERE conversation_id = 1", (err) => {
    if (err) {
      console.error('Erreur suppression messages chat général:', err);
      return res.status(500).send("Erreur lors de la suppression des messages");
    }

    // Log la réinitialisation du chat général
    db.run("INSERT INTO user_logs (user_id, action) VALUES (?, ?)", [req.session.user.id, 'general_chat_reset']);

    console.log('Chat général réinitialisé par', req.session.user.username);
    res.send({ success: true, message: "Chat général réinitialisé avec succès" });
  });
});

router.get("/private-folders/:id/parent", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  const folderId = req.params.id;

  db.get("SELECT parent_id FROM private_folders WHERE id = ?", [folderId], (err, folder) => {
    if (err) return res.status(500).send("Erreur récupération dossier");
    res.send({ parent_id: folder ? folder.parent_id : null });
  });
});

// Déplacer un dossier
router.put("/private-folders/:id/move", (req, res) => {
  if (!req.session.user || req.session.user.role !== "maître") {
    return res.status(403).send("Accès refusé");
  }

  const folderId = req.params.id;
  const { parent_id } = req.body;

  // Vérifier qu'on ne déplace pas un dossier dans lui-même ou ses sous-dossiers
  if (parent_id) {
    const checkCircular = (parentId, targetId) => {
      if (parentId === targetId) return true;
      // Vérifier récursivement les sous-dossiers
      db.get("SELECT parent_id FROM private_folders WHERE id = ?", [parentId], (err, folder) => {
        if (folder && folder.parent_id) {
          return checkCircular(folder.parent_id, targetId);
        }
        return false;
      });
    };

    if (checkCircular(parent_id, folderId)) {
      return res.status(400).send("Impossible de déplacer un dossier dans lui-même ou ses sous-dossiers");
    }
  }

  db.run(
    "UPDATE private_folders SET parent_id = ? WHERE id = ?",
    [parent_id || null, folderId],
    (err) => {
      if (err) return res.status(500).send("Erreur déplacement dossier");
      res.send({ success: true });
    }
  );
});

module.exports = router;
