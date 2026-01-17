const express = require("express");
const router = express.Router();
const db = require("../db");

// Middleware d'authentification pour questionnaire
function requireAuth(req, res, next) {
  if (!req.session.user) return res.status(401).send("Connectez-vous");
  next();
}

// Middleware pour vérifier que l'utilisateur n'est pas Maître (seulement Frères et Pères)
function requireNonMaster(req, res, next) {
  if (!req.session.user) return res.status(401).send("Connectez-vous");
  if (req.session.user.role === 'maître') return res.status(403).send("Accès refusé aux Maîtres");
  next();
}

// Middleware pour Maîtres uniquement
function requireMaster(req, res, next) {
  if (!req.session.user) return res.status(401).send("Connectez-vous");
  if (req.session.user.role !== 'maître') return res.status(403).send("Accès réservé aux Maîtres");
  next();
}



// GET admin - liste des questionnaires (Maîtres)
router.get("/admin", requireAuth, requireMaster, (req, res) => {
  res.sendFile(require("path").join(__dirname, "../public/questionnaire-list.html"));
});

// GET admin/questionnaire - page d'administration d'un questionnaire spécifique
router.get("/admin/questionnaire", requireAuth, requireMaster, (req, res) => {
  res.sendFile(require("path").join(__dirname, "../public/questionnaire-admin-specific.html"));
});

// GET admin/questionnaire/:id - récupérer les infos d'un questionnaire spécifique
router.get("/admin/questionnaire/:id", requireAuth, requireMaster, (req, res) => {
  const questionnaireId = req.params.id;

  db.get("SELECT * FROM questionnaires WHERE id = ?", [questionnaireId], (err, questionnaire) => {
    if (err) return res.status(500).send("Erreur récupération questionnaire");
    if (!questionnaire) return res.status(404).send("Questionnaire non trouvé");

    res.json(questionnaire);
  });
});

// GET questionnaires/list - récupérer la liste des questionnaires pour les Maîtres
router.get("/list", requireAuth, requireMaster, (req, res) => {
  db.all("SELECT * FROM questionnaires ORDER BY created_at DESC", [], (err, questionnaires) => {
    if (err) {
      console.error('Erreur SQL récupération questionnaires:', err);
      return res.status(500).send("Erreur récupération questionnaires");
    }
    res.json(questionnaires);
  });
});

// GET questionnaire/:id - page pour répondre à un questionnaire spécifique
router.get("/:id", (req, res) => {
  const questionnaireId = req.params.id;

  // Vérifier que l'utilisateur est connecté
  if (!req.session.user) {
    // Rediriger vers la page de connexion avec un paramètre de redirection
    return res.redirect('/login.html?redirect=' + encodeURIComponent('/questionnaire/' + questionnaireId));
  }

  // Vérifier que le questionnaire existe et est actif
  db.get("SELECT * FROM questionnaires WHERE id = ? AND is_active = 1", [questionnaireId], (err, questionnaire) => {
    if (err) return res.status(500).send("Erreur base de données");
    if (!questionnaire) return res.status(404).send("Questionnaire non trouvé");

    res.sendFile(require("path").join(__dirname, "../public/questionnaire.html"));
  });
});

// GET questionnaires - liste de tous les questionnaires actifs
router.get("/", requireAuth, (req, res) => {
  db.all("SELECT * FROM questionnaires WHERE is_active = 1 ORDER BY created_at DESC", [], (err, questionnaires) => {
    if (err) return res.status(500).send("Erreur récupération questionnaires");

    // Si c'est un Maître, afficher la liste des questionnaires
    if (req.session.user.role === 'maître') {
      res.sendFile(require("path").join(__dirname, "../public/questionnaire-list.html"));
    } else {
      // Pour les autres, rediriger vers le premier questionnaire actif
      if (questionnaires.length > 0) {
        res.redirect(`/questionnaire/${questionnaires[0].id}`);
      } else {
        res.send("Aucun questionnaire disponible pour le moment.");
      }
    }
  });
});

// GET :id/questions - récupérer les questions d'un questionnaire spécifique
router.get("/:id/questions", (req, res) => {
  const questionnaireId = req.params.id;

  // Vérifier si l'utilisateur est connecté
  if (!req.session.user) {
    return res.status(401).json({ error: 'auth_required', redirect: '/login.html' });
  }

  db.all("SELECT * FROM questions WHERE questionnaire_id = ? ORDER BY order_index", [questionnaireId], (err, questions) => {
    if (err) return res.status(500).send("Erreur récupération questions");
    res.json(questions);
  });
});

// POST :id/responses - soumettre les réponses à un questionnaire spécifique
router.post("/:id/responses", requireAuth, (req, res) => {
  const questionnaireId = req.params.id;
  const { responses } = req.body;
  const userId = req.session.user.id;

  if (!responses || !Array.isArray(responses)) {
    return res.status(400).send("Données invalides");
  }

  // Vérifier que l'utilisateur n'a pas déjà répondu à ce questionnaire
  db.get("SELECT id FROM questionnaire_responses WHERE questionnaire_id = ? AND user_id = ?", [questionnaireId, userId], (err, existing) => {
    if (err) return res.status(500).send("Erreur vérification réponse existante");
    if (existing) return res.status(400).send("Vous avez déjà répondu à ce questionnaire");

    // Insérer les nouvelles réponses
    let completed = 0;
    const total = responses.length;

    if (total === 0) return res.json({ success: true });

    responses.forEach(response => {
      const { question_id, response_text, response_value } = response;

      db.run(
        "INSERT INTO questionnaire_responses (questionnaire_id, user_id, question_id, response_text, response_value) VALUES (?, ?, ?, ?, ?)",
        [questionnaireId, userId, question_id, response_text || null, response_value || null],
        function(err) {
          if (err) {
            console.error("Erreur insertion réponse:", err);
            return res.status(500).send("Erreur sauvegarde réponse");
          }

          completed++;
          if (completed === total) {
            res.json({ success: true, message: "Réponses enregistrées avec succès" });
          }
        }
      );
    });
  });
});

// GET admin/responses - récupérer tous les utilisateurs ayant répondu
router.get("/admin/responses", requireAuth, requireMaster, (req, res) => {
  db.all(`
    SELECT DISTINCT u.id, u.pseudo, u.firstname, u.lastname, u.role,
           MAX(qr.submitted_at) as last_response
    FROM users u
    JOIN questionnaire_responses qr ON u.id = qr.user_id
    GROUP BY u.id
    ORDER BY last_response DESC
  `, [], (err, users) => {
    if (err) return res.status(500).send("Erreur récupération utilisateurs");
    res.json(users);
  });
});

// GET admin/responses/:userId - récupérer les réponses d'un utilisateur spécifique
router.get("/admin/responses/:userId", requireAuth, requireMaster, (req, res) => {
  const userId = req.params.userId;

  // Récupérer les infos utilisateur
  db.get("SELECT pseudo, firstname, lastname, role FROM users WHERE id = ?", [userId], (err, user) => {
    if (err) return res.status(500).send("Erreur récupération utilisateur");

    // Récupérer les réponses avec les questions
    db.all(`
      SELECT q.question_text, q.question_type, qr.response_text, qr.response_value, qr.submitted_at
      FROM questionnaire_responses qr
      JOIN questions q ON qr.question_id = q.id
      WHERE qr.user_id = ?
      ORDER BY q.order_index
    `, [userId], (err, responses) => {
      if (err) return res.status(500).send("Erreur récupération réponses");

      res.json({
        user: user,
        responses: responses
      });
    });
  });
});

// GET admin/responses - récupérer tous les utilisateurs ayant répondu (pour la liste)
router.get("/admin/responses", requireAuth, requireMaster, (req, res) => {
  db.all(`
    SELECT DISTINCT u.id, u.pseudo, u.firstname, u.lastname, u.role,
           MAX(qr.submitted_at) as last_response
    FROM users u
    JOIN questionnaire_responses qr ON u.id = qr.user_id
    GROUP BY u.id
    ORDER BY last_response DESC
  `, [], (err, users) => {
    if (err) return res.status(500).send("Erreur récupération utilisateurs");
    res.send(users);
  });
});

// GET admin/responses/questionnaire/:questionnaireId - récupérer toutes les réponses d'un questionnaire
router.get("/admin/responses/questionnaire/:questionnaireId", requireAuth, requireMaster, (req, res) => {
  const questionnaireId = req.params.questionnaireId;

  // Récupérer toutes les réponses pour ce questionnaire avec les infos utilisateur
  db.all(`
    SELECT qr.*, u.pseudo as user_pseudo, q.question_text, q.question_type
    FROM questionnaire_responses qr
    JOIN users u ON qr.user_id = u.id
    JOIN questions q ON qr.question_id = q.id
    WHERE qr.questionnaire_id = ?
    ORDER BY u.pseudo, q.order_index
  `, [questionnaireId], (err, responses) => {
    if (err) {
      console.error('Erreur récupération réponses questionnaire:', err);
      return res.status(500).send("Erreur récupération réponses");
    }

    res.json({
      userResponses: responses
    });
  });
});

// POST admin/questions - ajouter une question (Maîtres)
router.post("/admin/questions", requireAuth, requireMaster, (req, res) => {
  const { question_text, question_type, options, required, order_index } = req.body;

  if (!question_text || !question_type) {
    return res.status(400).send("Question et type requis");
  }

  // Vérifier que la table existe
  db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='questions'", (err, row) => {
    if (err || !row) {
      return res.status(500).send("Table questions n'existe pas");
    }

    db.run(
      "INSERT INTO questions (question_text, question_type, options, required, order_index) VALUES (?, ?, ?, ?, ?)",
      [question_text, question_type, options ? JSON.stringify(options) : null, required ? 1 : 0, order_index || 0],
      function(err) {
        if (err) {
          console.error('Erreur SQL lors de l\'insertion:', err);
          return res.status(500).send("Erreur création question: " + err.message);
        }
        res.json({ success: true, questionId: this.lastID });
      }
    );
  });
});

// GET admin/questions - récupérer toutes les questions
router.get("/admin/questions", requireAuth, requireMaster, (req, res) => {
  db.all("SELECT * FROM questions ORDER BY order_index", [], (err, questions) => {
    if (err) return res.status(500).send("Erreur récupération questions");
    res.json(questions);
  });
});

// DELETE admin/questions/:id - supprimer une question
router.delete("/admin/questions/:id", requireAuth, requireMaster, (req, res) => {
  const questionId = req.params.id;

  // Supprimer les réponses associées
  db.run("DELETE FROM questionnaire_responses WHERE question_id = ?", [questionId], (err) => {
    if (err) return res.status(500).send("Erreur suppression réponses");

    // Supprimer la question
    db.run("DELETE FROM questions WHERE id = ?", [questionId], (err) => {
      if (err) return res.status(500).send("Erreur suppression question");
      res.json({ success: true });
    });
  });
});

// POST admin/questionnaires - créer un nouveau questionnaire
router.post("/admin/questionnaires", requireAuth, requireMaster, (req, res) => {
  const { title, description } = req.body;
  const createdBy = req.session.user.id;

  if (!title) {
    return res.status(400).send("Le titre du questionnaire est requis");
  }

  db.run(
    "INSERT INTO questionnaires (title, description, created_by) VALUES (?, ?, ?)",
    [title, description || null, createdBy],
    function(err) {
      if (err) {
        console.error('Erreur SQL création questionnaire:', err);
        return res.status(500).send("Erreur création questionnaire");
      }

      // Log la création du questionnaire
      db.run("INSERT INTO user_logs (user_id, action) VALUES (?, ?)", [createdBy, `questionnaire_created_${this.lastID}`]);

      res.json({ success: true, questionnaireId: this.lastID });
    }
  );
});

// GET admin/questionnaires - récupérer tous les questionnaires
router.get("/admin/questionnaires", requireAuth, requireMaster, (req, res) => {
  db.all("SELECT * FROM questionnaires ORDER BY created_at DESC", [], (err, questionnaires) => {
    if (err) return res.status(500).send("Erreur récupération questionnaires");
    res.json(questionnaires);
  });
});

// GET admin/questionnaire/:id/questions - récupérer les questions d'un questionnaire spécifique
router.get("/admin/questionnaire/:id/questions", requireAuth, requireMaster, (req, res) => {
  const questionnaireId = req.params.id;

  db.all("SELECT * FROM questions WHERE questionnaire_id = ? ORDER BY order_index", [questionnaireId], (err, questions) => {
    if (err) return res.status(500).send("Erreur récupération questions");
    res.json(questions);
  });
});

// POST admin/questionnaire/:id/questions - ajouter une question à un questionnaire spécifique
router.post("/admin/questionnaire/:id/questions", requireAuth, requireMaster, (req, res) => {
  const questionnaireId = req.params.id;
  const { question_text, question_type, options, required, order_index } = req.body;

  if (!question_text || !question_type) {
    return res.status(400).send("Question et type requis");
  }

  db.run(
    "INSERT INTO questions (questionnaire_id, question_text, question_type, options, required, order_index) VALUES (?, ?, ?, ?, ?, ?)",
    [questionnaireId, question_text, question_type, options ? JSON.stringify(options) : null, required ? 1 : 0, order_index || 0],
    function(err) {
      if (err) {
        console.error('Erreur SQL lors de l\'insertion:', err);
        return res.status(500).send("Erreur création question: " + err.message);
      }
      res.json({ success: true, questionId: this.lastID });
    }
  );
});

// DELETE admin/questionnaire/:id - supprimer un questionnaire
router.delete("/admin/questionnaire/:id", requireAuth, requireMaster, (req, res) => {
  const questionnaireId = req.params.id;

  // Supprimer les réponses, questions, puis le questionnaire
  db.run("DELETE FROM questionnaire_responses WHERE questionnaire_id = ?", [questionnaireId], function(err) {
    if (err) {
      console.error('Erreur suppression réponses:', err);
      return res.status(500).send("Erreur suppression réponses: " + err.message);
    }

    db.run("DELETE FROM questions WHERE questionnaire_id = ?", [questionnaireId], function(err) {
      if (err) {
        console.error('Erreur suppression questions:', err);
        return res.status(500).send("Erreur suppression questions: " + err.message);
      }

      db.run("DELETE FROM questionnaires WHERE id = ?", [questionnaireId], function(err) {
        if (err) {
          console.error('Erreur suppression questionnaire:', err);
          return res.status(500).send("Erreur suppression questionnaire: " + err.message);
        }
        res.json({ success: true });
      });
    });
  });
});

// PUT admin/questionnaire/:id - modifier un questionnaire
router.put("/admin/questionnaire/:id", requireAuth, requireMaster, (req, res) => {
  const questionnaireId = req.params.id;
  const { title, description } = req.body;

  if (!title) {
    return res.status(400).send("Le titre du questionnaire est requis");
  }

  db.run(
    "UPDATE questionnaires SET title = ?, description = ? WHERE id = ?",
    [title, description || null, questionnaireId],
    (err) => {
      if (err) {
        console.error('Erreur mise à jour questionnaire:', err);
        return res.status(500).send("Erreur mise à jour questionnaire");
      }

      // Log la modification du questionnaire
      db.run("INSERT INTO user_logs (user_id, action) VALUES (?, ?)", [req.session.user.id, `questionnaire_modified_${questionnaireId}`]);

      res.json({ success: true });
    }
  );
});

// PUT admin/questionnaire/:id/toggle - activer/désactiver un questionnaire
router.put("/admin/questionnaire/:id/toggle", requireAuth, requireMaster, (req, res) => {
  const questionnaireId = req.params.id;

  // Récupérer le statut actuel
  db.get("SELECT is_active FROM questionnaires WHERE id = ?", [questionnaireId], (err, questionnaire) => {
    if (err) return res.status(500).send("Erreur récupération questionnaire");

    const newStatus = questionnaire.is_active ? 0 : 1;

    db.run("UPDATE questionnaires SET is_active = ? WHERE id = ?", [newStatus, questionnaireId], (err) => {
      if (err) return res.status(500).send("Erreur mise à jour statut");

      // Log l'activation/désactivation du questionnaire
      const action = newStatus ? `questionnaire_activated_${questionnaireId}` : `questionnaire_deactivated_${questionnaireId}`;
      db.run("INSERT INTO user_logs (user_id, action) VALUES (?, ?)", [req.session.user.id, action]);

      res.json({ success: true, is_active: newStatus });
    });
  });
});

// GET questionnaires/list - récupérer la liste des questionnaires pour les Maîtres
router.get("/list", requireAuth, requireMaster, (req, res) => {
  db.all("SELECT * FROM questionnaires ORDER BY created_at DESC", [], (err, questionnaires) => {
    if (err) {
      console.error('Erreur SQL récupération questionnaires:', err);
      return res.status(500).send("Erreur récupération questionnaires");
    }
    res.json(questionnaires);
  });
});

module.exports = router;
