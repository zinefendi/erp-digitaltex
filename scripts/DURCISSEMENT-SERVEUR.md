# Durcissement du serveur — commandes à coller (compte `digitaltex`, avec sudo)

État constaté le 09/12/2026 : **pare-feu ufw installé mais aucun réglage**, **fail2ban non installé**,
SSH joignable en root (`PermitRootLogin yes`). Seuls 22, 80 et 443 sont exposés (l'API 3000 et
PostgreSQL 5432/5433 n'écoutent que sur 127.0.0.1) : c'est déjà l'essentiel. Ce qui suit ferme
les trois portes restantes. **Tapez chaque bloc, dans l'ordre, en gardant votre session SSH ouverte
et en testant la connexion depuis un autre terminal avant de fermer.**

## 1. Pare-feu (ufw)

```
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status verbose
```

Attendu : `Status: active` et trois règles `ALLOW` (22, 80, 443). **Testez tout de suite une nouvelle
connexion SSH** ; si elle passe, fermez l'ancienne.

Remarque : Docker publie les ports 80/443 sans passer par ufw. Comme ce sont justement les ports
ouverts, le résultat est correct ; n'ajoutez pas Docker aux règles ufw.

## 2. SSH : plus de root, plus de mot de passe

```
B=/etc/ssh/sshd_config.d/99-durcissement.conf
sudo tee "$B" >/dev/null <<'FIN'
PermitRootLogin prohibit-password
PasswordAuthentication no
KbdInteractiveAuthentication no
X11Forwarding no
MaxAuthTries 4
FIN
sudo sshd -t && sudo systemctl reload ssh
```

Attendu : aucune sortie de `sshd -t` (configuration valide). **Testez une nouvelle connexion par clé**
avant de fermer la session. Pour revenir en arrière : `sudo rm /etc/ssh/sshd_config.d/99-durcissement.conf && sudo systemctl reload ssh`.

## 3. fail2ban (blocage des essais répétés)

```
sudo apt update && sudo apt install -y fail2ban
sudo tee /etc/fail2ban/jail.local >/dev/null <<'FIN'
[DEFAULT]
bantime  = 1h
findtime = 10m
maxretry = 5
backend  = systemd

[sshd]
enabled = true

[nginx-http-auth]
enabled = true

[nginx-botsearch]
enabled = true
FIN
sudo systemctl enable --now fail2ban
sudo fail2ban-client status
sudo fail2ban-client status sshd
```

Attendu : `Jail list: sshd, nginx-http-auth, nginx-botsearch` puis, pour `sshd`,
`Currently banned: N` et `Total failed: N` (les essais automatiques sont nombreux).

## 4. Vérifications finales

```
sudo ufw status numbered
sudo systemctl is-active fail2ban
sudo fail2ban-client status sshd
sudo ss -tlnp | grep -E ':(22|80|443|3000|5432)'
```

Attendu : pare-feu actif, fail2ban actif, et seuls 22/80/443 sur `0.0.0.0`.

## Ce qu'il ne faut PAS faire

- Ne pas installer de panneau d'administration web (cPanel-like) : surface d'attaque inutile.
- Ne pas ouvrir 5432/3000, même « temporairement pour tester » : ils sont volontairement en boucle locale.
- Ne pas mettre `bantime` à 24 h sans avoir vérifié que vos propres postes ne se font pas bloquer
  (le wifi de l'atelier peut sortir sur une seule adresse IP publique).
