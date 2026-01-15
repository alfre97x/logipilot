# Simple container for the local SEA solver placeholder
FROM node:18-alpine

WORKDIR /app

# Install dependencies
COPY package.json ./
# If you later add a lock file, uncomment the next line and copy it too
# COPY package-lock.json ./
RUN npm install --production

# Copy app source
COPY server.js ./server.js

EXPOSE 8080

CMD ["npm", "start"]
