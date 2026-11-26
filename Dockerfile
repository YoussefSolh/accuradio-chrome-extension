FROM mcr.microsoft.com/playwright:v1.65.1-jammy

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .

ENV DISPLAY=:99
CMD ["sh", "-c", "Xvfb :99 -screen 0 1280x1024x24 -nolisten tcp & sleep 1 && exec npx playwright test"]
