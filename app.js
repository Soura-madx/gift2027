import { createServer } from 'node:http';
import { createApp } from './server.mjs';

let application = null;

const server = createServer((req, res) => {
    if (application) {
        return application(req, res);
    }

    res.writeHead(503, {
        'Content-Type': 'application/json'
    });

    res.end(JSON.stringify({
        error: 'Server is initializing. Please try again.'
    }));
});

const PORT = Number(process.env.PORT || 3000);

server.listen(PORT, () => {
    console.log(`Server listening on port ${PORT}`);
});

createApp()
    .then(({ app }) => {
        application = app;
        console.log('Application and database initialized');
    })
    .catch((error) => {
        console.error('Initialization failed:', error);
    });