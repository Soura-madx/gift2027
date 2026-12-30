import { createServer } from 'node:http';

let application = null;
let initializationFailed = false;

const server = createServer((req, res) => {
    if (application) {
        return application(req, res);
    }

    res.writeHead(503, {
        'Content-Type': 'application/json'
    });

    res.end(JSON.stringify({
        error: initializationFailed
            ? 'Application initialization failed.'
            : 'Server is initializing. Please try again.'
    }));
});

const PORT = Number(process.env.PORT || 3000);

server.listen(PORT, () => {
    console.log(`Server listening on port ${PORT}`);
});

import('./server.mjs')
    .then(({ createApp }) => createApp())
    .then(({ app }) => {
        application = app;
        console.log('Application and database initialized');
    })
    .catch((error) => {
        initializationFailed = true;
        console.error('Initialization failed:', error);
    });