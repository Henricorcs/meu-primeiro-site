# Site estático servido pelo nginx. No Easypanel: serviço App, build por Dockerfile, porta 80.
FROM nginx:1.27-alpine

COPY . /usr/share/nginx/html

EXPOSE 80
