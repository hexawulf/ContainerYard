import { config } from "dotenv";
import { fileURLToPath } from "url";
import path from "path";
import bcrypt from "bcrypt";
import { PrismaClient } from "@prisma/client";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

config({ path: path.resolve(__dirname, "../../.env"), quiet: true });

async function main() {
  const prisma = new PrismaClient();

  try {
    // Sign-in looks up addresses in lower case.
    const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
    const adminPassword = process.env.ADMIN_PASSWORD;

    // ADMIN_PASSWORD is only needed until the first account exists, so it can
    // be removed from the environment after the first boot.
    const userCount = await prisma.user.count();
    if (userCount > 0) {
      console.log("Users already exist, skipping bootstrap admin creation");
      return;
    }

    if (!adminEmail || !adminPassword) {
      throw new Error("ADMIN_EMAIL and ADMIN_PASSWORD must be set to create the bootstrap admin (User table is empty)");
    }

    // The same rules as in src/config/env.ts and src/lib/placeholderSecrets.ts, which
    // run later: by then the published example password would already be stored.
    if (adminPassword.length < 12 || adminPassword.trim().toLowerCase().startsWith("change-me")) {
      throw new Error(
        "ADMIN_PASSWORD must have at least 12 characters and must not be the example value from .env.example",
      );
    }

    const hashedPassword = await bcrypt.hash(adminPassword, 12);
    await prisma.user.create({
      data: {
        email: adminEmail,
        password: hashedPassword,
        role: "ADMIN",
      },
    });

    console.log("Bootstrap admin user created from ADMIN_EMAIL");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error("Failed to seed database", error);
  process.exit(1);
});
