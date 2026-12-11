    
# Use Node.js 24 as the runtime
FROM node:24-bookworm-slim

# Set the working directory inside the container
WORKDIR /app

# Copy dependency files first
COPY package*.json ./

# Install production dependencies
RUN npm ci --omit=dev

# Copy application source code
COPY . .

# Set production environment
ENV NODE_ENV=production

# Replace 3000 with your actual backend port
EXPOSE 3003

# Start the backend
CMD ["npm", "start"]
