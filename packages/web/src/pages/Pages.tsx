export function LoginHelpPage() {
	return (
		<div className="hero min-h-screen">
			<div className="hero-content text-center">
				<div className="max-w-md space-y-3">
					<h1 className="text-2xl font-bold">Not signed in</h1>
					<p>
						Run <code className="kbd">uruk web</code> on the machine running
						uruk-server and open the login link it prints.
					</p>
				</div>
			</div>
		</div>
	);
}
