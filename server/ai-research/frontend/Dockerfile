FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY *.html /usr/share/nginx/html/
COPY echarts.min.js /usr/share/nginx/html/
COPY assets/ /usr/share/nginx/html/assets/
# The build context may have been extracted with umask 077. Only these public assets are served.
RUN chmod -R a+rX /usr/share/nginx/html
EXPOSE 80
