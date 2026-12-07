import { Button, Container, Title } from '@mantine/core';

export function App() {
  return (
    <Container py="xl">
      <Title order={1} mb="md">
        Design system MCP example
      </Title>
      {/* primary-action → Button (see design-system.json) */}
      <Button onClick={() => alert('Clicked')}>Primary action</Button>
    </Container>
  );
}
