# FLUX Backend — AWS Deployment Guide (`ap-south-1` Mumbai)

## 1. AWS Resources to Create
1. **RDS PostgreSQL 16** (`db.t4g.micro`, free tier eligible):
   - Database name: `gamers_g`
   - Allow inbound port `5432` **only** from your EC2 Security Group.
   - Enable automated daily backups.
2. **EC2 Instance** (`t3.small` or `t3.medium`, Ubuntu 24.04 LTS):
   - Open inbound ports: `22` (your IP only), `80` (HTTP), `443` (HTTPS).
3. **S3 Bucket** (private, `ap-south-1`):
   - Enable CORS for `PUT` pre-signed uploads from your frontend domain.

## 2. Server Setup (SSH into EC2)
```bash
sudo apt update && sudo apt install -y docker.io docker-compose-plugin git
sudo usermod -aG docker $USER
# Re-login, then:
git clone https://github.com/aaryan218/FLUX.git
cd FLUX
cp Backend/.env.example Backend/.env
chmod 600 Backend/.env
nano Backend/.env   # Fill DATABASE_URL (RDS), JWT_ACCESS_SECRET (openssl rand -hex 32), GOOGLE_*, CORS_ORIGINS
```

## 3. Run Database Migrations & Start Production Stack
```bash
# Run migrations against RDS PostgreSQL (inside Node or via api container)
docker compose -f docker-compose.prod.yml build
docker compose -f docker-compose.prod.yml run --rm api node ../database/scripts/migrate.js
docker compose -f docker-compose.prod.yml up -d
```

> **Note:** On `docker-compose.prod.yml`, Redis runs locally for **\$0/mo**. For Kafka/RabbitMQ, either add them to the compose file (recommended on `t3.medium`+) or point `KAFKA_BROKERS` / `RABBITMQ_URL` to managed starter tiers (Confluent Cloud / CloudAMQP).

## 4. Verify Live Health
```bash
curl http://localhost/health
curl http://localhost/ready
curl http://localhost/metrics | head -n 20
```

## 5. Free HTTPS (Let's Encrypt)
Once your domain (`api.<yourdomain>`) points to the EC2 public IP:
- Add an HTTPS server block in `infrastructure/nginx/nginx.conf` (or place Cloudflare Proxy in front for instant free TLS).
